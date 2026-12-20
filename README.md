# Fours

The website for a small film library that runs on one laptop. It is a static site (React, Vite, hls.js)
on GitHub Pages. The videos and the API come from the laptop through an ngrok tunnel.

- `public/config.json` holds the address of the API. Change it if the tunnel's address changes.
- `npm run dev` starts the site at http://localhost:5173.
- `./publish.sh` builds it and publishes it to GitHub Pages.
