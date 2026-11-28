package pos

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
)

const pbkdf2Iterations = 210000

func derive(pw string, salt []byte, iter int) []byte {
	k, _ := pbkdf2.Key(sha256.New, pw, salt, iter, 32) // only errors on a bad length/FIPS policy
	return k
}

// HashPassword derives a market password hash (PBKDF2-SHA256). The till
// re-derives it offline from the same salt and iteration count.
func HashPassword(pw string) MarketSecret {
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	return MarketSecret{
		Salt:       base64.StdEncoding.EncodeToString(salt),
		Iterations: pbkdf2Iterations,
		Hash:       base64.StdEncoding.EncodeToString(derive(pw, salt, pbkdf2Iterations)),
	}
}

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
