package main

// Seletor de pasta pelo portal do sistema (org.freedesktop.portal.FileChooser). No snap o seletor do
// Wails (GtkFileChooserDialog) roda dentro do sandbox e não enxerga pastas ocultas como ~/.config; o
// portal mostra o seletor fora dele e libera só a pasta escolhida (em /run/user/<uid>/doc/…).

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/godbus/dbus/v5"
)

// pickFolderPortal: caminho da pasta escolhida, "" se cancelou
func pickFolderPortal(title, current string) (string, error) {
	conn, err := dbus.ConnectSessionBus()
	if err != nil {
		return "", err
	}
	defer conn.Close()
	token := fmt.Sprintf("zeno%d", time.Now().UnixNano())
	sender := strings.ReplaceAll(strings.TrimPrefix(conn.Names()[0], ":"), ".", "_")
	want := dbus.ObjectPath("/org/freedesktop/portal/desktop/request/" + sender + "/" + token)
	match := func(p dbus.ObjectPath) error {
		return conn.AddMatchSignal(dbus.WithMatchObjectPath(p), dbus.WithMatchInterface("org.freedesktop.portal.Request"), dbus.WithMatchMember("Response"))
	}
	if err := match(want); err != nil {
		return "", err
	}
	ch := make(chan *dbus.Signal, 4)
	conn.Signal(ch)
	opts := map[string]dbus.Variant{
		"handle_token": dbus.MakeVariant(token),
		"directory":    dbus.MakeVariant(true),
		"modal":        dbus.MakeVariant(true),
	}
	if current != "" {
		opts["current_folder"] = dbus.MakeVariant(append([]byte(current), 0))
	}
	var handle dbus.ObjectPath
	obj := conn.Object("org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop")
	if err := obj.Call("org.freedesktop.portal.FileChooser.OpenFile", 0, "", title, opts).Store(&handle); err != nil {
		return "", err
	}
	// portais antigos devolvem outro caminho de request
	if handle != want {
		if err := match(handle); err != nil {
			return "", err
		}
	}
	for sig := range ch {
		if sig.Path != handle || len(sig.Body) < 2 {
			continue
		}
		return portalFolder(sig.Body[0], sig.Body[1])
	}
	return "", errors.New("portal: sem resposta")
}

// portalFolder: resposta do Request.Response (0 = ok, 1 = cancelou, 2 = erro) → caminho
func portalFolder(code, results any) (string, error) {
	switch c, _ := code.(uint32); c {
	case 0:
	case 1:
		return "", nil
	default:
		return "", errors.New("portal: o seletor de pastas falhou")
	}
	res, _ := results.(map[string]dbus.Variant)
	uris, _ := res["uris"].Value().([]string)
	if len(uris) == 0 {
		return "", nil
	}
	u, err := url.Parse(uris[0])
	if err != nil || u.Scheme != "file" {
		return "", fmt.Errorf("portal: URI inesperada %q", uris[0])
	}
	return u.Path, nil
}
