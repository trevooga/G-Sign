package security

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

var ErrAuth = errors.New("invalid Telegram authentication")

func Seal(key, plain []byte) ([]byte, error) {
	b, e := aes.NewCipher(key)
	if e != nil {
		return nil, e
	}
	g, e := cipher.NewGCM(b)
	if e != nil {
		return nil, e
	}
	n := make([]byte, g.NonceSize())
	if _, e = rand.Read(n); e != nil {
		return nil, e
	}
	return g.Seal(n, n, plain, []byte("g-sign:garmin-key:v1")), nil
}
func Open(key, data []byte) ([]byte, error) {
	b, e := aes.NewCipher(key)
	if e != nil {
		return nil, e
	}
	g, e := cipher.NewGCM(b)
	if e != nil {
		return nil, e
	}
	if len(data) < g.NonceSize() {
		return nil, errors.New("invalid encrypted key")
	}
	return g.Open(nil, data[:g.NonceSize()], data[g.NonceSize():], []byte("g-sign:garmin-key:v1"))
}
func mac(key []byte, s string) []byte {
	h := hmac.New(sha256.New, key)
	h.Write([]byte(s))
	return h.Sum(nil)
}
func AuthenticateInitData(raw, token string, now time.Time) (int64, error) {
	if token == "" || len(raw) > 16384 {
		return 0, ErrAuth
	}
	v, e := url.ParseQuery(raw)
	if e != nil {
		return 0, ErrAuth
	}
	for _, vals := range v {
		if len(vals) != 1 {
			return 0, ErrAuth
		}
	}
	hash, e := hex.DecodeString(v.Get("hash"))
	if e != nil || len(hash) != 32 {
		return 0, ErrAuth
	}
	v.Del("hash")
	fields := make([]string, 0, len(v))
	for k := range v {
		fields = append(fields, k)
	}
	sort.Strings(fields)
	for i, k := range fields {
		fields[i] = k + "=" + v.Get(k)
	}
	if !hmac.Equal(hash, mac(mac([]byte("WebAppData"), token), strings.Join(fields, "\n"))) {
		return 0, ErrAuth
	}
	stamp, e := strconv.ParseInt(v.Get("auth_date"), 10, 64)
	if e != nil {
		return 0, ErrAuth
	}
	age := now.Sub(time.Unix(stamp, 0))
	if age < -30*time.Second || age > time.Hour {
		return 0, ErrAuth
	}
	var user struct {
		ID int64 `json:"id"`
	}
	if json.Unmarshal([]byte(v.Get("user")), &user) != nil || user.ID <= 0 {
		return 0, ErrAuth
	}
	return user.ID, nil
}

func ValidateInitData(raw, token string, owner int64, now time.Time) error {
	id, e := AuthenticateInitData(raw, token, now)
	if e != nil || owner <= 0 || id != owner {
		return ErrAuth
	}
	return nil
}
