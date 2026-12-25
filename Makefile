.PHONY: dev build db-push db-seed models probe collect t3usage refresh refresh-setup refresh-check refresh-teardown \
	web-setup web-check web-teardown web-restart \
	help check deploy verify version logs main-checkout

# Local-only app: a single SQLite file (modelpick.db, gitignored). No docker.

# The daily refresh (bun run refresh: catalog → probe → collect → alerts) as a mini
# LaunchAgent. Template rendered with the repo path and $HOME; launchd starts
# the job with no shell profile, so the plist pins PATH to reach bun and the
# secrets-run shim (cache backend, no biometric needed). Logs in
# ~/Library/Logs, never /tmp (dotfiles CLAUDE.md, "Odds and ends").
REFRESH_LABEL := com.jkrumm.modelpick-refresh
REFRESH_PLIST := $(HOME)/Library/LaunchAgents/$(REFRESH_LABEL).plist
REFRESH_TMPL  := launchd/$(REFRESH_LABEL).plist.template
# The ntfy base URL is a private host: read from the homelab repo's config at setup time, never committed.
NTFY_CONFIG := $(HOME)/SourceRoot/homelab/config/ntfy/server.yml

# The always-on data server + TTS playground, same LaunchAgent mechanism. Not a Docker container:
# host-side writers (the refresh agent) share modelpick.db, and
# SQLite's fcntl locks do not cross the macOS/Docker-VM boundary — see the plist
# template's header for the two corruption incidents that settled this.
WEB_LABEL := com.jkrumm.modelpick-web
WEB_PLIST := $(HOME)/Library/LaunchAgents/$(WEB_LABEL).plist
WEB_TMPL  := launchd/$(WEB_LABEL).plist.template
WEB_URL   := http://localhost:7727
# The commit the running dashboard was built from, stamped by web-setup and
# web-restart once web-check answers ok:true; `make version` reads it back.
DEPLOYED_SHA := $(HOME)/.local/state/modelpick/deployed-sha
STAMP_SHA    := mkdir -p "$(dir $(DEPLOYED_SHA))" && git rev-parse HEAD > "$(DEPLOYED_SHA)"

# Create/sync the SQLite schema from src/db/schema.ts, then seed it.
db-push:
	bun run db:push

db-seed:
	bun run db:seed

models: ## Sync the IU catalog from the live /models legs (+ Replicate speech models); run `make db-push` first after pulling schema changes
	bun run models
	bun run import:replicate

probe: ## Probe every catalog model once (cents)
	bun run probe

collect: ## Collect leaderboard + price metrics
	bun run collect

t3usage: ## Fetch the published T3 Code usage shares (once a day, after 03:00 UTC; run `make db-push` first after pulling schema changes)
	bun run t3usage

refresh: ## Full refresh: catalog → probe → collect → alerts (run `make db-push` first after pulling schema changes)
	bun run refresh

dev:
	bun run dev

build:
	bun run build

refresh-setup: main-checkout ## Install + load the 06:00 daily refresh LaunchAgent (mini only)
	@test "$$(cat ~/.config/secrets/backend 2>/dev/null)" = cache || { echo "refresh-setup: dev host only (secrets backend is not 'cache')"; exit 1; }
	@test -x "$(HOME)/.local/bin/jobrun" || { echo "refresh-setup: $(HOME)/.local/bin/jobrun missing — run 'make setup' in dotfiles"; exit 1; }
	@mkdir -p "$(HOME)/Library/LaunchAgents" "$(HOME)/Library/Logs"
	@url=$${NTFY_URL:-$$(sed -n 's/^base-url: *"*\([^"]*\)"*$$/\1/p' $(NTFY_CONFIG) 2>/dev/null)}; \
		test -n "$$url" || echo "refresh-setup: NTFY_URL unknown ($(NTFY_CONFIG)) — release alerts will be skipped"; \
		sed -e 's|__HOME__|$(HOME)|g' -e 's|__REPO__|$(CURDIR)|g' -e "s|__NTFY_URL__|$$url|g" "$(REFRESH_TMPL)" > "$(REFRESH_PLIST)"
	@plutil -lint "$(REFRESH_PLIST)" >/dev/null
	@launchctl bootout "gui/$$(id -u)/$(REFRESH_LABEL)" 2>/dev/null || true
	@# bootout returns before teardown finishes; bootstrapping too early fails with error 5.
	@for _ in $$(seq 20); do launchctl print "gui/$$(id -u)/$(REFRESH_LABEL)" >/dev/null 2>&1 || break; sleep 0.5; done
	@launchctl bootstrap "gui/$$(id -u)" "$(REFRESH_PLIST)"
	@echo "✓ $(REFRESH_LABEL) loaded — 06:00 daily; logs ~/Library/Logs/modelpick-refresh.{log,err}"
	@echo "  run once now: launchctl kickstart gui/$$(id -u)/$(REFRESH_LABEL)"

refresh-check: ## Is the daily refresh agent loaded, and how did its last run end
	@launchctl print "gui/$$(id -u)/$(REFRESH_LABEL)" 2>/dev/null | grep -E 'state =|last exit code|pid =' || { echo "✗ $(REFRESH_LABEL) not loaded — make refresh-setup"; exit 1; }
	@tail -n 3 "$(HOME)/Library/Logs/modelpick-refresh.log" 2>/dev/null || true

refresh-teardown: ## Unload + remove the daily refresh LaunchAgent and its jobrun state (logs kept)
	@launchctl bootout "gui/$$(id -u)/$(REFRESH_LABEL)" 2>/dev/null || true
	@rm -f "$(REFRESH_PLIST)" "$(HOME)/.local/state/jobs/$(REFRESH_LABEL).json"
	@echo "✓ $(REFRESH_LABEL) removed"

# Both plist renders write $(CURDIR) into WorkingDirectory. A worktree has its own empty modelpick.db,
# so a LaunchAgent pointed there serves ok:false and crash-loops. Refuse before anything is built or written.
main-checkout:
	@git_dir=$$(git rev-parse --path-format=absolute --git-dir) && common=$$(git rev-parse --path-format=absolute --git-common-dir) && test -n "$$git_dir" && test "$$git_dir" = "$$common" || { echo "main-checkout: $(CURDIR) is not the main checkout (a worktree, or git < 2.31); run deploy from the main checkout, or the LaunchAgents point here"; exit 1; }

web-setup: main-checkout ## Build, then install + load the always-on dashboard LaunchAgent (mini only)
	@$(MAKE) --no-print-directory build
	@test "$$(cat ~/.config/secrets/backend 2>/dev/null)" = cache || { echo "web-setup: dev host only (secrets backend is not 'cache')"; exit 1; }
	@mkdir -p "$(HOME)/Library/LaunchAgents" "$(HOME)/Library/Logs"
	@sed -e 's|__HOME__|$(HOME)|g' -e 's|__REPO__|$(CURDIR)|g' "$(WEB_TMPL)" > "$(WEB_PLIST)"
	@plutil -lint "$(WEB_PLIST)" >/dev/null
	@launchctl bootout "gui/$$(id -u)/$(WEB_LABEL)" 2>/dev/null || true
	@# bootout returns before teardown finishes; bootstrapping too early fails with error 5.
	@for _ in $$(seq 20); do launchctl print "gui/$$(id -u)/$(WEB_LABEL)" >/dev/null 2>&1 || break; sleep 0.5; done
	@launchctl bootstrap "gui/$$(id -u)" "$(WEB_PLIST)"
	@$(MAKE) --no-print-directory web-check
	@$(STAMP_SHA)

web-check: ## Is the web agent loaded, and is IT the thing serving :7727
	@launchctl print "gui/$$(id -u)/$(WEB_LABEL)" 2>/dev/null | grep -E 'state =|last exit code|pid =' || { echo "✗ $(WEB_LABEL) not loaded — make web-setup"; exit 1; }
	@# /api/health is the probe target on purpose: it reads SQLite, so a hit proves
	@# server + secrets + DB path together. And the body is matched, not just the
	@# status code — a leftover `vite dev` on 7727 also answers 200, which once made
	@# this check pass against a server the agent never started.
	@for i in 1 2 3 4 5 6 7 8 9 10; do \
		body=$$(curl -s "$(WEB_URL)/api/health" 2>/dev/null); \
		case "$$body" in \
			*@react-refresh*) \
				echo "✗ :7727 is a vite dev server, not this agent — npx kill-port 7727, then make web-restart"; \
				exit 1 ;; \
			*'"ok":true'*) \
				echo "✓ $(WEB_URL)/api/health — 200, ok:true"; \
				exit 0 ;; \
		esac; \
		sleep 2; \
	done; \
	echo "✗ $(WEB_URL)/api/health never answered ok:true — tail ~/Library/Logs/modelpick-web.err"; \
	tail -n 20 "$(HOME)/Library/Logs/modelpick-web.err" 2>/dev/null; exit 1

web-restart: main-checkout build ## Rebuild and restart the dashboard without re-rendering the plist
	@launchctl kickstart -k "gui/$$(id -u)/$(WEB_LABEL)"
	@$(MAKE) --no-print-directory web-check
	@$(STAMP_SHA)

web-teardown: ## Unload + remove the dashboard LaunchAgent (logs kept)
	@launchctl bootout "gui/$$(id -u)/$(WEB_LABEL)" 2>/dev/null || true
	@rm -f "$(WEB_PLIST)"
	@echo "✓ $(WEB_LABEL) removed"

check: ## Local gate: typecheck + lint + test in parallel, non-zero if any fails
	@d=$$(mktemp -d); trap 'rm -rf "$$d"' EXIT; \
	bun run typecheck >$$d/typecheck 2>&1 & p1=$$!; \
	bun run lint >$$d/lint 2>&1 & p2=$$!; \
	bun run test >$$d/test 2>&1 & p3=$$!; \
	wait $$p1; s1=$$?; wait $$p2; s2=$$?; wait $$p3; s3=$$?; \
	cat $$d/typecheck $$d/lint $$d/test; \
	[ $$s1 -eq 0 ] && [ $$s2 -eq 0 ] && [ $$s3 -eq 0 ]

deploy: ## Ship the merged default branch: build + (re)install both LaunchAgents
	@$(MAKE) --no-print-directory web-setup
	@$(MAKE) --no-print-directory refresh-setup

verify: ## Probe the running dashboard on :7727; exit 0 = healthy
	@$(MAKE) --no-print-directory web-check

version: ## Print the deployed commit sha (what the factory checks a shipped commit against)
	@cat "$(DEPLOYED_SHA)" 2>/dev/null || { echo "unknown (no deploy recorded — make deploy)" >&2; exit 1; }

logs: ## Tail the last 30 lines of each modelpick log, then exit (no -f)
	@for f in modelpick-web.log modelpick-web.err modelpick-refresh.log modelpick-refresh.err; do \
		echo "=== $$f ==="; \
		if [ -f "$(HOME)/Library/Logs/$$f" ]; then tail -n 30 "$(HOME)/Library/Logs/$$f"; else echo "(no $(HOME)/Library/Logs/$$f)"; fi; \
	done

help: ## List available targets
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  %-18s %s\n", $$1, $$2}'
