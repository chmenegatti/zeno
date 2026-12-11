//go:build !linux

package main

import "errors"

func pickFolderPortal(title, current string) (string, error) {
	return "", errors.New("portal: só no Linux")
}
