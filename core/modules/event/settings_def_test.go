package event

import "testing"

func TestSettingsDef_Validate(t *testing.T) {
	for _, c := range []struct {
		in      Settings
		want    Settings
		wantErr bool
	}{
		{Settings{24, 12}, Settings{24, 12}, false},
		{Settings{0, 0}, Settings{0, DefaultWaitlistClaimHours}, false}, // 0 = the default claim window
		{Settings{-1, 12}, Settings{}, true},
		{Settings{721, 12}, Settings{}, true},
		{Settings{24, 169}, Settings{}, true},
	} {
		s := c.in
		err := SettingsDef.Validate(&s)
		if (err != nil) != c.wantErr || (!c.wantErr && s != c.want) {
			t.Errorf("%+v: got %+v, %v", c.in, s, err)
		}
	}
	if d := SettingsDef.Default(); d.ReminderHours != DefaultReminderHours || d.WaitlistClaimHours != DefaultWaitlistClaimHours {
		t.Errorf("default %+v", d)
	}
}
