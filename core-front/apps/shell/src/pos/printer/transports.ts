export interface SavedPrinter { kind: 'usb' | 'serial' | 'bluetooth'; usbVendorId?: number; usbProductId?: number; bluetoothId?: string; baudRate?: number }
export interface PrinterTransport { kind: SavedPrinter['kind']; saved: SavedPrinter; write(data: Uint8Array): Promise<void> }

/* eslint-disable @typescript-eslint/no-explicit-any */
const nav = () => navigator as any
const need = (kind: string, api: string) => {
  if (!(api in navigator)) throw new Error(`This browser cannot reach a ${kind} printer`)
  return nav()[api]
}
const BT_SERVICES = ['000018f0-0000-1000-8000-00805f9b34fb', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2']
const BT_CHUNK = 180

/** Runs writes one after the other, so two prints in flight never contend for the device. */
const queued = (fn: (d: Uint8Array) => Promise<void>) => {
  let tail: Promise<unknown> = Promise.resolve()
  return (d: Uint8Array): Promise<void> => {
    const r = tail.then(() => fn(d))
    tail = r.catch(() => {}) // a failed write must not block the next one
    return r
  }
}

async function usbTransport(dev: any): Promise<PrinterTransport> {
  await dev.open()
  if (!dev.configuration) await dev.selectConfiguration(1)
  const ifaces = [...dev.configuration.interfaces].sort((a: any, b: any) => Number(b.alternates[0].interfaceClass === 7) - Number(a.alternates[0].interfaceClass === 7)) // printer class first
  for (const i of ifaces) {
    const alt = i.alternates[0]
    const ep = alt.endpoints.find((x: any) => x.direction === 'out' && x.type === 'bulk')
    if (!ep) continue
    await dev.claimInterface(i.interfaceNumber)
    return { kind: 'usb', saved: { kind: 'usb', usbVendorId: dev.vendorId, usbProductId: dev.productId },
      write: queued(async (d) => {
        const r = await dev.transferOut(ep.endpointNumber, d)
        if (r?.status !== 'ok') throw new Error(`USB transfer failed: ${r?.status}`)
      }) }
  }
  throw new Error('No bulk OUT endpoint found on this USB device')
}

async function serialTransport(port: any, baudRate: number, info: { usbVendorId?: number; usbProductId?: number }): Promise<PrinterTransport> {
  if (!port.writable) await port.open({ baudRate }) // already open when reconnecting a granted port
  return { kind: 'serial', saved: { kind: 'serial', baudRate, ...info }, write: queued(async (d) => {
    const w = port.writable.getWriter()
    try { await w.write(d) } finally { w.releaseLock() }
  }) }
}

async function btCharacteristic(server: any): Promise<any> {
  for (const s of await server.getPrimaryServices()) {
    for (const c of await s.getCharacteristics()) if (c.properties.write || c.properties.writeWithoutResponse) return c
  }
  throw new Error('No writable Bluetooth characteristic found')
}

async function btTransport(dev: any): Promise<PrinterTransport> {
  let c = await btCharacteristic(dev.gatt.connected ? dev.gatt : await dev.gatt.connect())
  return { kind: 'bluetooth', saved: { kind: 'bluetooth', bluetoothId: dev.id }, write: queued(async (d) => {
    if (!dev.gatt.connected) { // link dropped: one reconnect attempt, then the write fails
      const server = await dev.gatt.connect()
      if (!dev.gatt.connected) throw new Error('Bluetooth printer is disconnected')
      c = await btCharacteristic(server)
    }
    for (let i = 0; i < d.length; i += BT_CHUNK) {
      const part = d.slice(i, i + BT_CHUNK)
      await (c.properties.writeWithoutResponse ? c.writeValueWithoutResponse(part) : c.writeValue(part))
    }
  }) }
}

export async function connectPrinter(kind: SavedPrinter['kind'], baudRate = 9600): Promise<PrinterTransport> {
  if (kind === 'usb') return usbTransport(await need(kind, 'usb').requestDevice({ filters: [] }))
  if (kind === 'serial') {
    const port = await need(kind, 'serial').requestPort()
    return serialTransport(port, baudRate, port.getInfo?.() ?? {})
  }
  return btTransport(await need(kind, 'bluetooth').requestDevice({ acceptAllDevices: true, optionalServices: BT_SERVICES }))
}

/** Reopens a saved printer without a dialog; null when the browser no longer offers it. */
export async function reconnectPrinter(saved: SavedPrinter): Promise<PrinterTransport | null> {
  if (saved.kind === 'usb') {
    const dev = (await need('usb', 'usb').getDevices()).find((d: any) => d.vendorId === saved.usbVendorId && d.productId === saved.usbProductId)
    return dev ? usbTransport(dev) : null
  }
  if (saved.kind === 'serial') {
    const ports: any[] = await need('serial', 'serial').getPorts()
    const port = ports.find((p) => { const i = p.getInfo(); return i.usbVendorId === saved.usbVendorId && i.usbProductId === saved.usbProductId })
    return port ? serialTransport(port, saved.baudRate ?? 9600, port.getInfo()) : null
  }
  const bt = need('bluetooth', 'bluetooth') // getDevices is behind a Chrome flag on some versions
  const dev = ((await bt.getDevices?.()) ?? []).find((d: any) => d.id === saved.bluetoothId)
  return dev ? btTransport(dev) : null
}
