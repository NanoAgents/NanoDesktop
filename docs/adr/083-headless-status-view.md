# ADR-083. One-time status view for a personal execution host

An owner may have a connected execution host without a desktop window.
Execution pairing under ADR-080 and a remote browser under ADR-062 are
independent. A connected execution host grants the browser no permissions.

## Discovery

The existing authenticated `nano-remote.v1` upgrade advertises the optional
`X-Nano-Viewer-Profile` header. The desktop sends `desktop-v1`. An interactive
headless host can offer `headless-status-v1`. The server reports that profile
only for the current owner's live socket. With legacy hosts the profile is
absent and actual capabilities still come from the negotiated welcome.
The independent execution registration may be online even with no browser
link. Its presence allows neither a transfer nor a run from the browser.

## Local admission

In an existing `nano-harness host serve --interactive` console, enter
`view-web`. Open the device in the same account in the browser. Enter
`view-web` followed by the six digits shown in that browser. Enter
`view-web off` to close the offer or disconnect the viewer. Closing the
terminal input or exiting the host also drops the offer. No stored browser
approval is read or created.

Only the signed-in generation and the selected host workspace can serve a
view. The viewer proves possession of its browser key using the existing
device, relay viewer and nonce challenge. The existing pairing deadline
applies. One explicit offer admits one browser, once. A wrong code, a lost
connection or a retired account closes the link. A second browser cannot use
that grant. The server is still a TLS relay and sees messages in transit.

## Projection

The approval includes `profile: "headless-status-v1"`. The browser verifies
the code locally and accepts only a one-time welcome with no desktop shell
(all shell numbers zero), no event channels and one command,
`headless_status_v1`. Older viewers cannot mount a desktop. New viewers
reject a mixed or expanded grant. They mount the separate status card and
never install the desktop transport.

An empty request object reads `{ protocol: 1, openTransfers: number }`.
The count includes ordinary open native transfer sessions, including idle
sessions. It excludes Fusion pairs and web copies. There are no session IDs,
messages, attachments, prompts, credentials or control commands. Refresh is
manual. Disconnecting the viewer never interrupts work. Signing out or
revoking a device or a web session ends the view through the existing
account and relay lifecycle.
