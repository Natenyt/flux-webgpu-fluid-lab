# Flux WebGPU Fluid Lab

An interactive WebGPU fluid simulation with a GPU Navier–Stokes solver, vorticity, procedural foam, and quality tiers scaling from Low through a virtual 32K mode with up to five million particles.

## Run locally

Serve this directory from `localhost` so the browser treats WebGPU as a secure context:

```powershell
python -m http.server 4173 --bind 127.0.0.1
```

Then open `http://127.0.0.1:4173` in a WebGPU-capable browser.

## Deployment

The project is a static site and can be deployed directly with the Vercel CLI:

```powershell
vercel --prod
```
