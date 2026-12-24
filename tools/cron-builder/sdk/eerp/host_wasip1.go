//go:build wasip1

package eerp

import "unsafe"

// The two host functions EERP's runner provides (core/internal/cron/wasm.go):
// call hands it a JSON request and returns the response's length; result
// copies that response into the given buffer.
//
//go:wasmimport eerp call
func hostCall(ptr unsafe.Pointer, n uint32) uint32

//go:wasmimport eerp result
func hostResult(ptr unsafe.Pointer)

func init() {
	transport = func(req []byte) []byte {
		n := hostCall(unsafe.Pointer(unsafe.SliceData(req)), uint32(len(req)))
		out := make([]byte, n)
		if n > 0 {
			hostResult(unsafe.Pointer(unsafe.SliceData(out)))
		}
		return out
	}
}
