# One image, two processes: web (default CMD) and worker (`command: ["worker.js"]` in compose).
# The worker reads bills with the Claude Code CLI (ADR 0006), so the runtime is Debian slim, not distroless:
# the CLI needs bash and glibc, and poppler-utils (pdftoppm) for PDFs. Only the worker gets a credential.
# Bases pinned by multi-arch index digest; raise deliberately (ADR 0007).

# Claude Code CLI, pinned (the model claude-opus-5-5 needs >= 2.1.280). npm needs Node >= 22 to install it;
# its postinstall copies this platform's native binary over bin/claude.exe, and only that binary is kept.
# The binary must match Anthropic's release manifest for this version
# (https://downloads.claude.ai/claude-code-releases/2.1.332/manifest.json, platforms.linux-*.checksum),
# whose GPG signature was checked against the key fingerprint in the Claude Code setup docs before pinning.
# A new version needs both checksums from its own signed manifest.
FROM node:26.13.0-trixie-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072 AS claude
ARG CLAUDE_CODE_VERSION=2.1.332
ARG CLAUDE_SHA256_AMD64=a2df1f41bb00250992926420d0063f89b127cb81abdd284dbefb80c50ff1d026
ARG CLAUDE_SHA256_ARM64=50c305fcb8912851ce774429131d94ed6f84edbe3d8d0ed7a59dade5d893acc0
ARG TARGETARCH
ENV DISABLE_UPDATES=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
RUN npm install --global --no-fund --no-audit "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && cp "$(npm root --global)/@anthropic-ai/claude-code/bin/claude.exe" /claude \
 && case "${TARGETARCH}" in amd64) sum="${CLAUDE_SHA256_AMD64}" ;; arm64) sum="${CLAUDE_SHA256_ARM64}" ;; *) exit 1 ;; esac \
 && echo "${sum}  /claude" | sha256sum -c - \
 && [ "$(HOME=/tmp /claude --version | cut -d' ' -f1)" = "${CLAUDE_CODE_VERSION}" ]

FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS build
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
# Pinned: a Debian security update retires this version from the mirror and fails the build; raise it then.
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils=25.03.0-5+deb13u4 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=claude /claude /usr/local/bin/claude
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 TZ=UTC DISABLE_UPDATES=1
COPY --from=build /src/.next/standalone ./
COPY --from=build /src/.next/static ./.next/static
COPY --from=build /src/public ./public
COPY --from=build /src/dist/scripts/start-web.js ./start-web.js
COPY --from=build /src/dist/worker/index.js ./worker.js
# An operator's command, run in the worker: sends a document Dues could not take to Intake again (deploy/README.md).
COPY --from=build /src/dist/scripts/intake-resend.js ./intake-resend.js
# The web's PDF text layer, run as a child with a time limit (src/reading/page-text.ts childTextLayer).
COPY --from=build /src/dist/scripts/page-text.js ./page-text.js
# PDFium for the PDF text layer, the worker's and the web's child (src/reading/pdfium-text-layer.ts resolves its WASM from node_modules).
COPY --from=build /src/node_modules/@embedpdf/pdfium ./node_modules/@embedpdf/pdfium
COPY --from=build /src/drizzle ./drizzle
# The generic Claim form the package build fills when a Fund has none (src/claim-package); its caller reads it from here.
COPY --from=build /src/src/claims/claim-form.docx ./src/claims/claim-form.docx
# ponytail: app files stay root-owned and read-only to the app; give .next/cache to the user if ISR or next/image arrive.
USER 65532:65532
EXPOSE 3000
# The base entrypoint runs a .js file with bun, and any command on PATH (such as `claude`) as itself.
CMD ["start-web.js"]
