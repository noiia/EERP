package pos

import (
	"crypto/subtle"
	"encoding/base64"
)

// CheckPassword compares in constant time.
func CheckPassword(s MarketSecret, pw string) bool {
	salt, err := base64.StdEncoding.DecodeString(s.Salt)
	if err != nil {
		return false
	}
	want, err := base64.StdEncoding.DecodeString(s.Hash)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(want, derive(pw, salt, s.Iterations)) == 1
}
