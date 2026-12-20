# Fours

A video site that runs on one laptop. People upload films from any device, the laptop cuts each one into
four-second pieces in up to four qualities, and the player picks the best quality the connection can carry.

**Live site: [omdeepb69.github.io/Fours](https://omdeepb69.github.io/Fours/)** (it shows "No signal" when the laptop is off)

![The library, with films drawn as wide as they are long](docs/images/home.webp)

- [What it does](#what-it-does)
- [How it works](#how-it-works)
- [Set it up](#set-it-up)
- [Publish the website](#publish-the-website)
- [Run it day to day](#run-it-day-to-day)
- [Settings and limits](#settings-and-limits)
- [Security](#security)
- [When something goes wrong](#when-something-goes-wrong)
- [API](#api)
- [What is in this repo](#what-is-in-this-repo)

## What it does

### The seek bar is the stream

The bar under a film is made of its real four-second pieces. A piece fills in when it arrives from the laptop, and
a taller piece came in a better quality. Yellow is the piece on screen.

![The player, with pieces arriving in different qualities](docs/images/player.webp)

### Uploads that survive a bad connection

A film is sent in 8 MB parts, three at a time. If the connection drops or you press Pause, choose the same file again
and only the missing parts are sent.

![Uploading a film in parts](docs/images/upload.webp)

### Made for phones too

It follows the device's light or dark setting. When the laptop can't be reached, the page turns the blue of a TV
without a signal and keeps trying.

![Four phone screens: the library, the player, the library in dark mode, and the no signal page](docs/images/phones.webp)

Also included: accounts, likes, comments, view counts, search, and a list of what was watched most today.

**Player keys:** <kbd>Space</kbd> or <kbd>K</kbd> plays and pauses, <kbd>←</kbd> <kbd>→</kbd> move one piece,
<kbd>M</kbd> mutes, <kbd>F</kbd> goes full screen.

## How it works

The website is a set of static files on GitHub Pages. Everything else runs in Docker on one computer, and an
[ngrok](https://ngrok.com) tunnel gives it a public address without opening any ports on the router.

```mermaid
flowchart LR
  browser([Browser])
  pages[GitHub Pages<br/>the website]
  ngrok[ngrok tunnel]
  subgraph laptop [Your computer]
    edge[edge<br/>allowed paths, CORS, rate limits]
    gateway[gateway<br/>routing and cache]
    api[api<br/>accounts, uploads, comments]
    stream[stream<br/>playlists and pieces]
    transcoder[transcoder<br/>ffmpeg]
    mq[[RabbitMQ]]
    db[(PostgreSQL)]
    cache[(Redis)]
    media[(Object storage)]
  end
  browser --> pages
  browser --> ngrok --> edge --> gateway
  gateway --> api
  gateway --> stream
  api --> db
  api --> cache
  api --> media
  api -- "cut this film" --> mq --> transcoder
  transcoder --> media
  transcoder --> db
  stream --> media
```

### From upload to playback

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as api
  participant S as Object storage
  participant Q as RabbitMQ
  participant T as transcoder
  B->>A: POST /videos (title, size)
  A-->>B: id, part size, number of parts
  loop each 8 MB part, 3 at a time
    B->>A: PUT /videos/{id}/parts/{n}
    A->>S: store the part
  end
  B->>A: POST /videos/{id}/complete
  A->>S: join the parts
  A->>Q: transcode {id}
  A-->>B: 202, processing
  Q->>T: transcode {id}
  T->>S: read the original
  T->>S: write pieces, playlists and a thumbnail
  T->>T: mark the film ready
  B->>A: GET /videos/{id} until it is ready
```

Some choices worth knowing about:

- **A queue sits between uploading and cutting.** Cutting a film takes far longer than a web request should. The API
  answers at once, and the transcoder works through the queue one film at a time.
- **Every quality is cut at the same moments.** ffmpeg puts a keyframe exactly every four seconds in all of them, so
  the player can switch quality between any two pieces.
- **The main playlist is written last.** Once it exists, every file it lists exists too.
- **Doing work twice is harmless.** A repeated part or a redelivered job overwrites the same file or row.
- **A bad file doesn't block the queue.** A job is tried three times, then moved to a dead-letter queue, and the film is
  marked as failed.
- **Views are counted in Redis,** so a popular film doesn't keep locking a database row.

The server was designed with [Covise](https://github.com/Omdeepb69/CoVise), which turns the drawing in
[`server/system.yaml`](server/system.yaml) into the service scaffolding, the Docker Compose file and the gateway config.

**Built with:** FastAPI, PostgreSQL, Redis, RabbitMQ, SeaweedFS, ffmpeg and nginx on the server; React, TypeScript,
Vite and hls.js on the website.

## Set it up

### What you need

| Tool | Why | Get it |
| --- | --- | --- |
| Linux, macOS, or Windows with WSL 2 | The scripts are written for bash | [WSL guide](https://learn.microsoft.com/windows/wsl/install) |
| Docker with Compose 2.24.4 or newer | Runs the whole server | [docs.docker.com](https://docs.docker.com/get-started/get-docker/) |
| ngrok and a free account | Gives the server a public address | [ngrok.com/download](https://ngrok.com/download) |
| Node.js 22 or newer | Builds the website | [nodejs.org](https://nodejs.org) |
| git, curl, openssl | Used by the scripts | Usually already installed |

Plan for about 2 GB of free memory and 10 GB of free disk space. Fours has been tested on Linux only. On macOS, `live.sh`
also needs `setsid` (`brew install util-linux`, then follow the note it prints about your PATH).

### 1. Get your own copy

Press **Fork** at the top of this page, then clone your fork:

```bash
git clone https://github.com/YOUR-NAME/Fours.git
cd Fours
```

### 2. Log in to ngrok

Copy the command from [your ngrok dashboard](https://dashboard.ngrok.com/get-started/your-authtoken) and run it once:

```bash
ngrok config add-authtoken YOUR-TOKEN
```

### 3. Run the setup script

```bash
./setup.sh
```

The script:

1. checks that the tools are installed, recent enough and running;
2. creates `server/.env` with random passwords, and allows only your website to use the server from a browser;
3. builds the server, which can take several minutes the first time;
4. starts it, opens the tunnel, and checks that it answers;
5. writes the public address to `web/public/config.json`, so the website knows where to find it.

You can run it again at any time. It keeps your passwords and your films.

It works out your website's address from your fork. If you use another address, such as your own domain, say so:

```bash
./setup.sh --site https://films.example.com
```

### Try it without going public

You don't need ngrok or GitHub Pages to try Fours on one computer:

```bash
./setup.sh --local
cd web && npm ci && npm run dev
```

Then open http://localhost:5173.

## Publish the website

1. Save the new address:
   ```bash
   git add -A && git commit -m "Point the website at my server"
   ```
2. Build and push it:
   ```bash
   ./publish.sh
   ```
3. The first time, check **Settings → Pages** in your GitHub repo. It should deploy from the branch `gh-pages`, folder
   `/ (root)`.

Your site appears at `https://YOUR-NAME.github.io/Fours/` after a minute or two. The address is case-sensitive.

Run `./publish.sh` again after every change to `web/`. It pushes your source to `main` and replaces the built site on
`gh-pages`.

## Run it day to day

| Command | What it does |
| --- | --- |
| `server/live.sh start` | Starts the server and opens the tunnel. Also use this after a restart of the computer. |
| `server/live.sh start --local` | Starts the server without a tunnel. |
| `server/live.sh stop` | Closes the tunnel and stops the server. Films are kept. |
| `server/live.sh status` | Shows each service and the public address. |
| `server/live.sh logs transcoder` | Follows the log of one service. Leave out the name to see all of them. |
| `server/live.sh remove <film id>` | Deletes a film. Its id is the last part of its address, after `#/watch/`. |

The computer has to stay on and awake while people are watching.

**After you change server code,** run `./setup.sh` again to rebuild and restart it.

**To delete everything,** including all films and accounts:

```bash
cd server && docker compose down --volumes && rm .env
```

## Settings and limits

Private settings are in `server/.env`, which git ignores. **Keep a copy of it:** the database can't be opened without its
passwords.

| Setting | Meaning | Default |
| --- | --- | --- |
| `SITE_ORIGIN` | The only website that may use the server from a browser | from your fork |
| `JWT_SECRET` | Signs logins. Changing it logs everyone out. | random |
| `DB_PASSWORD`, `MQ_PASSWORD` | Passwords of PostgreSQL and RabbitMQ. They can't be changed here after the first start. | random |
| `EDGE_PORT`, `GATEWAY_PORT`, `MQ_UI_PORT` | Ports on this computer, if the defaults are taken | 8091, 8090, 15673 |

The limits are low because Fours was made for a laptop. They are constants in the code:

| Limit | Value | Where |
| --- | --- | --- |
| Size of one film | 200 MB | `MAX_VIDEO_BYTES` in `server/services/api/app/routes.py`, `MAX_BYTES` in `web/src/uploader.ts` |
| Length of one film | 10 minutes | `MAX_DURATION_S` in `server/services/transcoder/app/handlers.py`, `MAX_SECONDS` in `web/src/uploader.ts` |
| All uploads together | 2 GB | `MAX_LIBRARY_BYTES` in `server/services/api/app/routes.py` |
| Qualities | 240p, 360p, 480p, 720p | `LADDER` in `server/services/transcoder/app/handlers.py` |
| Automatic quality stops at | 480p | `AUTO_LIMIT` in `web/src/player.tsx` |

### What the free ngrok plan allows

[The free plan](https://ngrok.com/docs/pricing-limits/free-plan-limits) sends 1 GB and answers 20,000 requests a month.
One gigabyte is about an hour and a half of film at 480p, for all viewers together. When it runs out, the site shows
"No signal" until the next month. That is why automatic quality stops at 480p. For more, use a paid plan or another
tunnel: anything that forwards to `http://localhost:8091` works.

## Security

- **Only a few paths are public.** The tunnel reaches `edge`, which allows the website's own API calls and the films, and
  answers 404 to everything else. The database, queue, storage and API docs can't be reached from outside.
- **Passwords are hashed** with Argon2, and login attempts are rate limited.
- **The public password in the code is harmless.** `covise-dev-secret` protects the object storage, which can only be
  reached by the other containers.
- **Anyone can create an account and upload.** There is no email check and no moderation, and every film is public. Use
  `server/live.sh remove` to delete a film, and `server/live.sh stop` to go offline at once.

## When something goes wrong

| You see | Try this |
| --- | --- |
| The site says "No signal" | Run `server/live.sh status`. If services are stopped or the tunnel is off, run `server/live.sh start`. If both are fine, check that the public address matches `web/public/config.json`, then your ngrok usage for the month. |
| "No signal", but only on your own website | `SITE_ORIGIN` in `server/.env` must be your site's address without a path, such as `https://you.github.io`. Correct it with `./setup.sh --site`. |
| `port is already allocated` | Change the port in `server/.env`, then run `./setup.sh`. |
| `ngrok isn't logged in` | Do [step 2](#2-log-in-to-ngrok) again. |
| `The tunnel didn't open` | The free plan allows one address. Close other ngrok windows that use it. |
| A film stays on "Cutting this film into pieces" | Films are cut one at a time, so it may be waiting. Follow it with `server/live.sh logs transcoder`. |
| Films stop and start | The computer's upload speed is too low for that quality. Choose a lower one in the player, or use a cable instead of Wi-Fi. |
| `Docker already has Fours data made with other passwords` | `server/.env` was deleted. Put your copy back, or follow the message to start empty. |

## API

All paths start with `/api`. Send `Authorization: Bearer <token>` where a login is needed. Through a free ngrok address,
also send `ngrok-skip-browser-warning: 1`, or browsers get ngrok's warning page instead of an answer.

| Request | What it does | Login |
| --- | --- | --- |
| `POST /signup`, `POST /login` | Returns a token that lasts 12 hours | |
| `GET /videos`, `GET /videos?q=words` | The newest films, or a search | |
| `GET /trending` | The most watched films today | |
| `GET /videos/{id}` | One film and its status | |
| `POST /videos` | Starts an upload | yes |
| `PUT /videos/{id}/parts/{n}` | Sends one part | yes |
| `GET /videos/{id}/parts` | Lists the parts that arrived | yes |
| `POST /videos/{id}/complete` | Joins the parts and queues the film | yes |
| `POST /videos/{id}/views` | Counts a view | |
| `GET`, `PUT`, `DELETE /videos/{id}/like` | Reads, adds or removes your like | yes |
| `GET /videos/{id}/comments` | Comments, newest first | |
| `POST /videos/{id}/comments` | Adds a comment | yes |

Films are under `/stream/videos/{id}/`: `master.m3u8` for any HLS player, and `thumb.jpg`.

## What is in this repo

```text
setup.sh                  sets everything up
publish.sh                builds the website and publishes it
web/                      the website
  public/config.json      the address of the server
  src/player.tsx          the player and its seek bar
  src/uploader.ts         uploading in parts, with retry and resume
server/
  live.sh                 start, stop, status, logs, remove
  system.yaml             the design, which opens in Covise
  docker-compose.yml      made by Covise
  docker-compose.override.yml   the additions: edge, local ports, limits
  edge/                   the config of the public entrance
  services/api/app/       accounts, uploads, films, likes, comments
  services/transcoder/app/      the worker that runs ffmpeg
  services/stream/app/    sends playlists and pieces
  services/*/gen/         made by Covise, don't edit
```
