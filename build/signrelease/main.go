// Command signrelease signs releases so the app's updater can trust them.
//
//	go run ./build/signrelease keygen
//	    creates the private key (once) and prints the public key, which goes
//	    in main.go (updatePublicKey).
//	go run ./build/signrelease manifest <zip> <version> <download-url> [notes.md]
//	    prints latest.json, the file the app checks for updates.
//
// The private key is read from $DIFFSCOPE_UPDATE_KEY (used by CI) or from
// ~/.config/diffscope/update-signing.key. Never commit it. If it is lost, or
// replaced, installed copies reject later updates and have to be reinstalled
// by hand.
package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
)

var b64 = base64.StdEncoding

func keyFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		log.Fatal(err)
	}
	return filepath.Join(home, ".config", "diffscope", "update-signing.key")
}

func privateKey() ed25519.PrivateKey {
	text := os.Getenv("DIFFSCOPE_UPDATE_KEY")
	if text == "" {
		data, err := os.ReadFile(keyFile())
		if err != nil {
			log.Fatalf("no signing key: set DIFFSCOPE_UPDATE_KEY or create %s", keyFile())
		}
		text = string(data)
	}
	seed, err := b64.DecodeString(strings.TrimSpace(text))
	if err != nil || len(seed) != ed25519.SeedSize {
		log.Fatal("the signing key is not a base64 ed25519 seed")
	}
	return ed25519.NewKeyFromSeed(seed)
}

func publicText(k ed25519.PrivateKey) string {
	return b64.EncodeToString(k.Public().(ed25519.PublicKey))
}

func keygen() {
	path := keyFile()
	if _, err := os.Stat(path); errors.Is(err, fs.ErrNotExist) {
		_, k, err := ed25519.GenerateKey(nil)
		if err != nil {
			log.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			log.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(b64.EncodeToString(k.Seed())+"\n"), 0o600); err != nil {
			log.Fatal(err)
		}
	}
	fmt.Println(publicText(privateKey()))
}

func manifest(zip, version, url, notesFile string) {
	data, err := os.ReadFile(zip)
	if err != nil {
		log.Fatal(err)
	}
	var notes []byte
	if notesFile != "" {
		notes, _ = os.ReadFile(notesFile) // notes are optional
	}
	sum := sha256.Sum256(data)
	out, err := json.MarshalIndent(map[string]any{
		"schemaVersion": 1,
		"version":       version,
		"notes":         string(notes),
		"artifacts": []any{map[string]any{
			"url":           url,
			"filename":      filepath.Base(zip),
			"size":          len(data),
			"platform":      "darwin", // one universal build serves both kinds of Mac
			"digestAlgo":    "sha256",
			"digest":        b64.EncodeToString(sum[:]),
			"signatureAlgo": "ed25519",
			"signature":     b64.EncodeToString(ed25519.Sign(privateKey(), sum[:])),
		}},
	}, "", "  ")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(string(out))
}

func main() {
	log.SetFlags(0)
	args := os.Args[1:]
	switch {
	case len(args) == 1 && args[0] == "keygen":
		keygen()
	case len(args) == 1 && args[0] == "public":
		fmt.Println(publicText(privateKey()))
	case (len(args) == 4 || len(args) == 5) && args[0] == "manifest":
		args = append(args, "")
		manifest(args[1], args[2], args[3], args[4])
	default:
		log.Fatal("usage: signrelease keygen | public | manifest <zip> <version> <url> [notes.md]")
	}
}
