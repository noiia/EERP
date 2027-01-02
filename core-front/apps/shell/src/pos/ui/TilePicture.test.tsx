import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AT_ONCE, TilePicture } from './TilePicture'

const grid = (from: number, n: number) => <>{Array.from({ length: n }, (_, i) => <TilePicture key={from + i} id={`p${from + i}`} version="v 1" />)}</>
const started = (c: Element) => [...c.querySelectorAll('img')].filter((x) => x.hasAttribute('src'))

describe('TilePicture', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('never loads more than AT_ONCE pictures together, whatever unmounts', () => {
    const { container, rerender } = render(grid(0, 40))
    const first = started(container)
    expect(first).toHaveLength(AT_ONCE)
    expect(first[0]).toHaveAttribute('src', '/api/pictures/p0?v=v%201')
    fireEvent.load(first[0]!)
    expect(started(container)).toHaveLength(AT_ONCE + 1)

    // Another search: the running downloads keep their place, the waiting ones leave the queue.
    const running = started(container).slice(1)
    rerender(grid(100, 40))
    expect(started(container)).toHaveLength(0)
    running.forEach((el) => fireEvent.load(el))
    expect(started(container).map((x) => x.getAttribute('src'))).toEqual([0, 1, 2, 3].map((i) => `/api/pictures/p${100 + i}?v=v%201`))
    for (let i = 0; i < 40; i++) fireEvent.load(container.querySelectorAll('img')[i]!)
    expect(started(container)).toHaveLength(40)
  })

  it('tries a refused picture again later, twice, then gives up', () => {
    const { container } = render(<TilePicture id="p" />)
    const img = container.querySelector('img')!
    const set = vi.spyOn(img, 'src', 'set')
    for (const n of [1, 2, 2]) {
      fireEvent.error(img)
      act(() => { vi.advanceTimersByTime(2000) })
      expect(set).toHaveBeenCalledTimes(n)
    }
  })

  it('shows a skeleton while loading and reveals the image on load', () => {
    const { container } = render(<TilePicture id="p-load" version="v1" />)
    const img = container.querySelector('img')!
    expect(container.querySelector('.MuiSkeleton-root')).not.toBeNull()
    expect(img).toHaveStyle({ opacity: '0' })

    fireEvent.load(img)
    expect(container.querySelector('.MuiSkeleton-root')).toBeNull()
    expect(img).toHaveStyle({ opacity: '1' })
    expect(container.querySelector('svg[data-icon="box-open"]')).toBeNull()
  })

  it('shows the box-open fallback and hides the broken image after retries fail', () => {
    const { container, rerender } = render(<TilePicture id="p-fail" version="v1" />)
    const img = container.querySelector('img')!

    for (let i = 0; i < 3; i++) {
      fireEvent.error(img)
      if (i < 2) {
        expect(container.querySelector('.MuiSkeleton-root')).not.toBeNull()
        expect(container.querySelector('svg[data-icon="box-open"]')).toBeNull()
        act(() => { vi.advanceTimersByTime(2000) })
      }
    }

    expect(container.querySelector('.MuiSkeleton-root')).toBeNull()
    expect(img).toHaveStyle({ display: 'none' })
    expect(container.querySelector('svg[data-icon="box-open"]')).not.toBeNull()

    rerender(<TilePicture id="p-next" version="v1" />)
    expect(container.querySelector('.MuiSkeleton-root')).not.toBeNull()
    expect(container.querySelector('svg[data-icon="box-open"]')).toBeNull()
    expect(img).not.toHaveStyle({ display: 'none' })
  })
})
