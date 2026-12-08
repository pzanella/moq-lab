# Access control (JWT)

By default the stream is public: anyone who can reach the port can watch it,
and also publish to the relay. Add `--auth` or `--auth-key FILE` to accept
only connections that carry a valid [JWT](https://jwt.io/introduction). Both
work with every mode.

```bash
# A new signing key for this run only. Old tokens stop working on the next run.
./stream.sh bbb --auth

# Your own signing key, so the tokens you give out stay valid across runs.
# Create the key once (the moq-lab image exists after the first ./stream.sh run):
podman run --rm --entrypoint moq moq-lab auth generate --out - > my-key.jwk
./stream.sh bbb --auth-key my-key.jwk
```

At startup, `stream.sh` prints a viewer token and the relay URL with the
token already in it:

```
Auth enabled: the relay only accepts connections with a valid JWT.
Viewer token (subscribe only, valid for 24 hours):
  eyJ0eXAiOiJKV1Qi...
Relay URL for the player: https://localhost:4443/?jwt=eyJ0eXAiOiJKV1Qi...
```

How it works:

- The relay checks every connection, and every call to its HTTP API
  ([Relay HTTP API](relay-http-api.md)). The relay does not read the token itself: inside the
  container, `moq auth serve` checks it against the signing key and tells
  the relay what the token allows. A request without a token, or with a
  token signed by another key, is refused (HTTP `401`).
- The viewer token can only **subscribe**. It cannot publish.
- `stream.sh` also signs a publish token for its own publishers (the content
  stream, the ads, and the SGAI signaling). You don't need to do anything for
  these.
- The key and tokens are made with the `moq auth` command inside the Podman
  image, so you don't need any other tool on your machine.

Keep `my-key.jwk` private: anyone who has it can sign their own tokens. To
make more viewer tokens with your key (for example, with a different expiry
time), use `moq auth sign`. `'**'` means every broadcast:

```bash
podman run --rm -i --entrypoint moq moq-lab auth sign --key - --subscribe '**' \
  --expires "$(( $(date +%s) + 3600 ))" < my-key.jwk
```
