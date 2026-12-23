package vault

import "testing"

// web/src/vault/address.test.ts builds addresses of the same file.
func TestLinksTo(t *testing.T) {
	const id = "f57b28b8-61b5-42f3-bf0f-48a11f32b172"
	for _, tc := range []struct {
		page, id string
		want     bool
	}{
		{id, id, true},
		{"launch-plan-4fz7ua", id, true},
		{"an-older-name-4fz7ua", id, true},
		{"launch-plan-e4fz7ua", id, true},
		{"Launch-Plan-4FZ7UA", id, true},
		{"4fz7ua", id, true},
		{"4fz7ua", "f57b28b861b542f3bf0f48a11f32b172", true},
		{"launch-plan-f4fz7ua", id, false},
		{"launch-plan-4fz7ub", id, false},
		{"launch-plan-fz7ua", id, false},
		{"launch-plan", id, false},
		{"", id, false},
		{"main", "main", true},
		{"launch-main-note", "main-note", false},
		// In base 36 this ID ends in 48a11f32b172. So does another file's ID.
		{"48a11f32b172", "000000a8b8b4522927a21e5f504438ce", true},
		{"11111111-1111-4111-8111-48a11f32b172", "000000a8b8b4522927a21e5f504438ce", false},
	} {
		if got := LinksTo(tc.page, tc.id); got != tc.want {
			t.Errorf("LinksTo(%q, %q) = %v", tc.page, tc.id, got)
		}
	}
}
