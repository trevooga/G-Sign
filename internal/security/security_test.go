package security

import (
	"encoding/hex"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"testing"
	"time"
)

func signed(token string, owner int64, date time.Time) string {
	v := url.Values{"user": {fmt.Sprintf(`{"id":%d,"first_name":"Owner"}`, owner)}, "auth_date": {fmt.Sprint(date.Unix())}, "query_id": {"query"}, "signature": {"signed-by-telegram"}}
	keys := []string{}
	for k := range v {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for i, k := range keys {
		keys[i] = k + "=" + v.Get(k)
	}
	v.Set("hash", hex.EncodeToString(mac(mac([]byte("WebAppData"), token), strings.Join(keys, "\n"))))
	return v.Encode()
}
func TestInitData(t *testing.T) {
	now := time.Now()
	valid := signed("token", 42, now)
	tests := []struct {
		name, raw, token string
		owner            int64
		ok               bool
	}{{"valid", valid, "token", 42, true}, {"wrong owner", valid, "token", 43, false}, {"wrong token", valid, "other", 42, false}, {"expired", signed("token", 42, now.Add(-2*time.Hour)), "token", 42, false}, {"future", signed("token", 42, now.Add(time.Hour)), "token", 42, false}, {"duplicate", valid + "&user=x", "token", 42, false}, {"tampered", strings.Replace(valid, "query_id=query", "query_id=evil", 1), "token", 42, false}, {"malformed", "%invalid", "token", 42, false}}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			e := ValidateInitData(tc.raw, tc.token, tc.owner, now)
			if (e == nil) != tc.ok {
				t.Fatalf("auth result: %v", e)
			}
		})
	}
}
func TestEncryption(t *testing.T) {
	key := make([]byte, 32)
	a, e := Seal(key, []byte("private-api-key"))
	if e != nil {
		t.Fatal(e)
	}
	b, _ := Seal(key, []byte("private-api-key"))
	if string(a) == string(b) {
		t.Fatal("nonce reused")
	}
	plain, e := Open(key, a)
	if e != nil || string(plain) != "private-api-key" {
		t.Fatal("cannot decrypt")
	}
	a[len(a)-1] ^= 1
	if _, e = Open(key, a); e == nil {
		t.Fatal("tampering accepted")
	}
	if _, e = Open(key, []byte("short")); e == nil {
		t.Fatal("short ciphertext accepted")
	}
}
