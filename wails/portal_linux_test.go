package main

import (
	"testing"

	"github.com/godbus/dbus/v5"
)

func TestPortalFolder(t *testing.T) {
	ok := map[string]dbus.Variant{"uris": dbus.MakeVariant([]string{"file:///run/user/1000/doc/ab12/Insom%20nia"})}
	if p, err := portalFolder(uint32(0), ok); err != nil || p != "/run/user/1000/doc/ab12/Insom nia" {
		t.Fatal(p, err)
	}
	if p, err := portalFolder(uint32(1), nil); err != nil || p != "" {
		t.Fatal("cancelar:", p, err)
	}
	if _, err := portalFolder(uint32(2), nil); err == nil {
		t.Fatal("erro do portal passou")
	}
	if _, err := portalFolder(uint32(0), map[string]dbus.Variant{"uris": dbus.MakeVariant([]string{"https://x/y"})}); err == nil {
		t.Fatal("URI não-file passou")
	}
}
