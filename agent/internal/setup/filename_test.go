package setup

import "testing"

func TestFromFileName(t *testing.T) {
	cases := []struct {
		name   string
		server string
		code   string
		ok     bool
	}{
		{"xperteer-agent--servicedesk.xperteer.com--ABCD-EFGH-JKLM-NPQR.exe", "https://servicedesk.xperteer.com", "ABCD-EFGH-JKLM-NPQR", true},
		{`C:\Users\a\Downloads\xperteer-agent--servicedesk.xperteer.com--abcd-efgh-jklm-npqr (1).exe`, "https://servicedesk.xperteer.com", "ABCD-EFGH-JKLM-NPQR", true},
		{"/tmp/xperteer-agent--sd.example.de--K7QM-2XPA-9DHT.exe", "https://sd.example.de", "K7QM-2XPA-9DHT", true},
		{"xperteer-agent.exe", "", "", false},
		{"xperteer-agent--localhost--ABCD-EFGH-JKLM.exe", "", "", false},
		{"xperteer-agent--sd.example.de--ABCD-EFGH.exe", "", "", false},
		{"xperteer-agent--sd.example.de--ABCD-EFGH-JKLM-NPQR-STUV.exe", "", "", false},
		{"xperteer-agent--sd.example.de:8443--ABCD-EFGH-JKLM.exe", "", "", false},
	}
	for _, c := range cases {
		got, ok := FromFileName(c.name)
		if ok != c.ok || got.Server != c.server || got.Code != c.code {
			t.Errorf("%s: got %+v %v", c.name, got, ok)
		}
	}
}
