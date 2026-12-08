# Relay HTTP API

The relay exposes a plain HTTP API on the same port (TCP) alongside the QUIC
stream (UDP). You can use it to inspect what is being served.

```bash
# List all active broadcasts
curl http://localhost:4443/announced

# Fetch the catalog for a single-rendition stream
curl -s http://localhost:4443/fetch/bbb.hang/catalog.json | jq

# Fetch the catalog for an --abr-ladder stream
curl -s http://localhost:4443/fetch/bbb.multi.hang/catalog.json | jq

# Fetch the SGAI events catalog (see docs/modes/sgai.md)
curl -s http://localhost:4443/fetch/bbb-events/catalog | jq
```

The `/announced` endpoint is also used by the container startup script to
know when the relay is ready before publishing starts.

With `--auth` or `--auth-key`, every call needs a token, or the relay answers
`401`. Add the viewer token that `stream.sh` prints:

```bash
curl "http://localhost:4443/announced?jwt=<viewer token>"
```
