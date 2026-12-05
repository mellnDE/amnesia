# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, please use **GitHub Private Vulnerability Reporting** (`Security` → `Advisories` → `Report a vulnerability` on this repository) to submit a confidential report with:

- A clear description of the vulnerability and affected components
- Steps to reproduce or a proof of concept
- Potential impact and suggested remediation, if known

We aim to acknowledge reports within 72 hours and provide regular status updates until a fix is released.

## Security Architecture & Threat Models

Detailed threat models, sandboxing boundaries, and regression-tested findings are documented in:

- [Security Overview & Testing Process](docs/security/README.md)
- [Installable Modules Security Model](docs/security/MODULES.md) (sandboxed iframes, CSP, host API grants, `module-runner` container isolation, and ed25519 trust)
- [Skills, Sandbox & MCP Threat Model](docs/security/MCP.md)
- [Claude Code CLI Integration Threat Model](docs/security/CLAUDE-CODE.md)
- [Antigravity CLI Integration Threat Model](docs/security/ANTIGRAVITY.md)
- [Security Findings Register](docs/security/FINDINGS.md)
