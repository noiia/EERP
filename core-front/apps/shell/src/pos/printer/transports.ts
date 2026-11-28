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

async function usbTransport(dev: any): Promise<PrinterTransport> {
  await dev.open()
  if (!dev.configuration) await dev.selectConfiguration(1)
  for (const i of dev.configuration.interfaces) {
    const alt = i.alternates[0]
    const ep = alt.endpoints.find((x: any) => x.direction === 'out' && x.type === 'bulk')
    if (!ep) continue
    await dev.claimInterface(i.interfaceNumber)
    return { kind: 'usb', saved: { kind: 'usb', usbVendorId: dev.vendorId, usbProductId: dev.productId },
      write: async (d) => { await dev.transferOut(ep.endpointNumber, d) } }
  }
  throw new Error('No bulk OUT endpoint found on this USB device')
}

async function serialTransport(port: any, baudRate: number, info: { usbVendorId?: number; usbProductId?: number }): Promise<PrinterTransport> {
  await port.open({ baudRate })
  const w = port.writable.getWriter()
  return { kind: 'serial', saved: { kind: 'serial', baudRate, ...info }, write: (d) => w.write(d) }
}

async function btTransport(dev: any): Promise<PrinterTransport> {
  const server = await dev.gatt.connect()
  for (const s of await server.getPrimaryServices()) {
    for (const c of await s.getCharacteristics()) {
      if (!c.properties.write && !c.properties.writeWithoutResponse) continue
      return { kind: 'bluetooth', saved: { kind: 'bluetooth', bluetoothId: dev.id },
        write: async (d) => {
          for (let i = 0; i < d.length; i += BT_CHUNK) {
            const part = d.slice(i, i + BT_CHUNK)
            await (c.properties.writeWithoutResponse ? c.writeValueWithoutResponse(part) : c.writeValue(part))
          }
        } }
    }
  }
  throw new Error('No writable Bluetooth characteristic found')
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
