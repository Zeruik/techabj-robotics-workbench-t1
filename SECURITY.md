# Security

## Local data

The web application runs on the loopback interface and handles imported robot files in the browser. It does not upload model files. Mesh URLs are resolved from the selected files; absolute paths, URI schemes, parent-directory traversal and ambiguous basenames are rejected. Do not expose the local server to a network interface unless you add and review suitable access controls.

The launcher validates its local state record, URL and process identity before checking or stopping the server. Runtime state, logs, test reports and staging output are excluded from the public release candidate.

## Reporting a vulnerability

Please do not include private robot files, credentials or personal computer details in a public issue. Report a reproducible security problem without sensitive attachments and allow time for a fix before public disclosure.

## Engineering limits

Collision scans sample poses and cannot guarantee continuous collision freedom. A model without accurate collision geometry cannot receive a meaningful collision result. Treat generated joint ranges, geometry-derived mass and box-based inertia as engineering estimates that require independent review before controlling physical hardware.
