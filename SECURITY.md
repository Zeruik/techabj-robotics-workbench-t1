# Security

## Local data

The web application runs on the loopback interface and handles imported robot files in the browser. It does not upload model files. Mesh URLs are resolved from the selected files; absolute paths, URI schemes, parent-directory traversal and ambiguous basenames are rejected. Do not expose the local server to a network interface unless you add and review suitable access controls.

The Python development launcher validates its local state record, URL and process identity before checking or stopping the server. Runtime state, logs, test reports and staging output are excluded from the public release candidate.

The portable EXE embeds a static website and listens on IPv4 loopback. Static assets use GET and HEAD. The installed launchers expose GET /api/system and a same-origin JSON POST /api/ask for optional inference. Closing its control window ends the service. It installs no background service or scheduled task. Windows builds are unsigned. Check the release source and published SHA-256 before running.

The page-local agent API can read model metadata, preview configuration plans, run discrete scans and export packages. Use trusted browser agents and extensions only. A browser controller can also click the visible confirmation button. The AI dialog sends text to the selected endpoint on confirmation. Local processes and browser extensions can access local services. Only use trusted endpoints. Close the dialog to clear the key. Model metadata, user input and system summaries may be sensitive. No credentials are bundled. Review manually shared prompts, model names, dimensions, mesh metadata and exported archives before distribution. A saved .urdfw project can contain additional resources selected with the folder. The ROS 2 export copies referenced resources only. Neither format is a data anonymizer.

## Reporting a vulnerability

Please do not include private robot files, credentials or personal computer details in a public issue. Report a reproducible security problem without sensitive attachments and allow time for a fix before public disclosure.

## Engineering limits

Collision scans sample poses and cannot guarantee continuous collision freedom. A model without accurate collision geometry cannot receive a meaningful collision result. Treat generated joint ranges, geometry-derived mass and box-based inertia as engineering estimates that require independent review before controlling physical hardware.
