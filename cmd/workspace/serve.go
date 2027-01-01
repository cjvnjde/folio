package main

import (
	"context"
	"errors"
	"mime"
	"net"
	"net/http"
	"path/filepath"
	"time"

	"folio/internal/ai"
	"folio/internal/backup"
	"folio/internal/bridge"
	"folio/internal/document"
	"folio/internal/pdf"
	"folio/internal/server"
	"folio/internal/sheet"
	"folio/internal/tools"
	"folio/internal/vault"
	"folio/web"
)

// serve builds the services, connects them and answers requests until ctx ends.
func serve(ctx context.Context, cfg config) error {
	// Not every system knows the type, and a browser runs no module without it.
	if err := mime.AddExtensionType(".mjs", "text/javascript"); err != nil {
		return err
	}
	store, err := vault.Open(cfg.data)
	if err != nil {
		return err
	}
	defer store.Close()
	pdfs := pdf.NewReader(filepath.Join(cfg.data, "cache", "pdf"))
	store.SetPDFExtractor(func(ctx context.Context, data []byte) (string, []string, error) {
		doc, err := pdfs.Read(ctx, data)
		if err != nil {
			return "", nil, err
		}
		return doc.Title, doc.Pages, nil
	})
	store.SetDocumentExtractor(document.Supported, document.ExtractSections)
	cfg.ai.Web.PDFs, cfg.mcp.Web.PDFs = pdfs, pdfs
	sheets := sheet.NewEngine(filepath.Join(cfg.data, "cache", "sheets"))
	cfg.ai.Sheets, cfg.mcp.Sheets = sheets, sheets
	assistant, err := ai.New(cfg.ai, store)
	if err != nil {
		return err
	}
	defer assistant.Close()
	store.SetSemanticSearch(assistant.SemanticSearch)
	mcpWeb := tools.NewWebAccess(cfg.mcp.Web)
	assistant.OnSearchChange(mcpWeb.ConfigureSearch)
	cfg.mcp.WebAccess = mcpWeb
	git, err := backup.New(cfg.data, store, cfg.git)
	if err != nil {
		return err
	}
	defer git.Close()

	// Whatever runs from here on stops before the services above close.
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	screens := tools.NewScreens()
	cfg.mcp.Screens = screens
	cfg.mcp.AILogs = assistant
	mcp, err := bridge.New(ctx, cfg.mcp, store, git)
	if err != nil {
		return err
	}
	handler, err := server.New(cfg.server, server.Services{Vault: store, AI: assistant, Git: git, MCP: mcp, App: web.Files(), Screens: screens})
	if err != nil {
		return err
	}
	go store.RunRetention(ctx)
	go store.RunPDFIndexer(ctx)
	go assistant.StartSearchIndexer(ctx)
	go git.Run(ctx)
	// Before the first request, so that a browser finds the answers that go on.
	if err := assistant.Resume(); err != nil {
		return err
	}
	if err := assistant.StartTasks(ctx); err != nil {
		return err
	}
	return listen(ctx, cfg.listen, handler, 8*time.Second)
}

// listen answers requests until ctx ends. Those that are under way then have some
// time left to finish.
func listen(ctx context.Context, addr string, handler http.Handler, left time.Duration) error {
	srv := http.Server{
		Addr: addr, Handler: handler, MaxHeaderBytes: 16 << 10,
		// An upload gets longer: internal/server/assets.go.
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 2 * time.Minute, IdleTimeout: 90 * time.Second,
		BaseContext: func(net.Listener) context.Context { return ctx },
	}
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), left)
	defer cancel()
	err := srv.Shutdown(shutdown)
	if errors.Is(err, context.DeadlineExceeded) {
		// Mostly an upload. The browser sends it again.
		return srv.Close()
	}
	return err
}
