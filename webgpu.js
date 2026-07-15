"use strict";

(() => {
  const originalCanvas = document.querySelector("#fluid-canvas");
  const statusLabel = document.querySelector("#status-label");

  if (!navigator.gpu || !window.isSecureContext) {
    showWebGPUError("WebGPU requires a supported browser, hardware acceleration, and HTTPS or localhost.");
    return;
  }

  startWebGPU().catch((error) => {
    console.error("WebGPU initialization failed.", error);
    showWebGPUError(error.message || "The WebGPU device could not start.");
  });

  function showWebGPUError(message) {
    statusLabel.textContent = "WEBGPU REQUIRED";
    const panel = document.querySelector("#gpu-error");
    panel.querySelector("p").textContent = message;
    panel.hidden = false;
  }

  async function startWebGPU() {
    const canvas = originalCanvas;
    const gpuError = document.querySelector("#gpu-error");
    const fpsValue = document.querySelector("#fps-value");
    const particleValue = document.querySelector("#particle-value");
    const gridValue = document.querySelector("#grid-value");
    const pressureValue = document.querySelector("#pressure-value");
    const qualityLabel = document.querySelector("#quality-label");
    const gpuValue = document.querySelector("#gpu-value");
    const pauseButton = document.querySelector("#pause-button");
    const resetButton = document.querySelector("#reset-button");
    const fullscreenButton = document.querySelector("#fullscreen-button");
    const soundButton = document.querySelector("#sound-button");
    const qualityControl = document.querySelector("#quality-control");
    const qualityOutput = document.querySelector("#quality-output");

    statusLabel.textContent = "REQUESTING WEBGPU DEVICE";
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("No WebGPU adapter was returned.");

    const requiredLimits = {
      maxTextureDimension2D: adapter.limits.maxTextureDimension2D,
      maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 256 * 1024 * 1024),
    };
    const device = await adapter.requestDevice({ requiredLimits });
    const context = canvas.getContext("webgpu");
    if (!context) throw new Error("The canvas could not create a WebGPU context.");

    const canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format: canvasFormat, alphaMode: "opaque" });

    device.addEventListener("uncapturederror", (event) => {
      console.error(`WebGPU validation error: ${event.error?.message || String(event.error)}`);
    });
    device.lost.then((info) => {
      statusLabel.textContent = `WEBGPU DEVICE LOST — ${info.reason || "RELOAD TO RECOVER"}`.toUpperCase();
    });

    const isCompact = matchMedia("(max-width: 800px)").matches;
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const qualityTiers = isCompact
      ? [
          { name: "LOW", resolution: 144, pressure: 9, particles: 100000 },
          { name: "MEDIUM", resolution: 208, pressure: 13, particles: 150000 },
          { name: "HIGH", resolution: 288, pressure: 18, particles: 220000 },
          { name: "EXTRA HIGH", resolution: 1152, pressure: 42, particles: 350000 },
          { name: "ULTRA", resolution: 2304, pressure: 58, particles: 500000 },
          { name: "2X ULTRA", resolution: 4096, pressure: 76, particles: 700000 },
          { name: "RIP GPU", resolution: 5120, pressure: 92, particles: 900000 },
          { name: "8K", resolution: 7680, pressure: 112, particles: 1100000, extreme: true },
          { name: "16K", resolution: 15360, pressure: 128, particles: 1300000, extreme: true },
          { name: "32K", resolution: 30720, pressure: 144, particles: 1500000, extreme: true },
        ]
      : [
          { name: "LOW", resolution: 176, pressure: 10, particles: 120000 },
          { name: "MEDIUM", resolution: 272, pressure: 15, particles: 180000 },
          { name: "HIGH", resolution: 384, pressure: 20, particles: 300000 },
          { name: "EXTRA HIGH", resolution: 1536, pressure: 52, particles: 600000 },
          { name: "ULTRA", resolution: 3072, pressure: 66, particles: 1000000 },
          { name: "2X ULTRA", resolution: 4096, pressure: 80, particles: 1500000 },
          { name: "RIP GPU", resolution: 5120, pressure: 96, particles: 2000000 },
          { name: "8K", resolution: 7680, pressure: 112, particles: 2750000, extreme: true },
          { name: "16K", resolution: 15360, pressure: 128, particles: 3500000, extreme: true },
          { name: "32K", resolution: 30720, pressure: 144, particles: 5000000, extreme: true },
        ];
    const MAX_PHYSICAL_RESOLUTION = Math.min(device.limits.maxTextureDimension2D, isCompact ? 2304 : 5120);
    const MAX_PARTICLE_COUNT = Math.min(
      qualityTiers.at(-1).particles,
      Math.floor(device.limits.maxStorageBufferBindingSize / 16),
    );
    qualityTiers.forEach((tier) => { tier.particles = Math.min(tier.particles, MAX_PARTICLE_COUNT); });

    const palettes = {
      cyan: [[0.08, 0.52, 0.62], [0.05, 0.86, 0.92], [0.22, 0.38, 0.5]],
      violet: [[0.35, 0.12, 0.82], [0.68, 0.25, 0.95], [0.08, 0.48, 0.72]],
      ember: [[0.95, 0.2, 0.07], [1.0, 0.52, 0.11], [0.54, 0.08, 0.18]],
    };

    const config = {
      force: 0.72,
      curl: reducedMotion ? 12 : 32,
      foam: 0.78,
      qualityIndex: 2,
      pressureIterations: qualityTiers[2].pressure,
      particleCount: qualityTiers[2].particles,
      userQualityLocked: false,
      velocityDissipation: 0.992,
      dyeDissipation: 0.9975,
      palette: "cyan",
      paused: false,
    };

    const PARAM_SIZE = 96;
    const PARAM_SLOTS = 256;
    const PARAM_STRIDE = Math.max(256, device.limits.minUniformBufferOffsetAlignment);
    const paramsBuffer = device.createBuffer({
      label: "Frame parameter ring",
      size: PARAM_STRIDE * PARAM_SLOTS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    let paramsCursor = 0;

    function currentTint() {
      return palettes[config.palette][1];
    }

    function makeParams(overrides = {}) {
      const size = overrides.size || [resources?.width || 1, resources?.height || 1];
      return {
        size,
        count: overrides.count ?? config.particleCount,
        mode: overrides.mode ?? config.qualityIndex,
        dt: overrides.dt ?? 0.016,
        dissipation: overrides.dissipation ?? 1,
        aspect: overrides.aspect ?? canvas.width / Math.max(1, canvas.height),
        radius: overrides.radius ?? 0.0012,
        point: overrides.point || [0.5, 0.5],
        value: overrides.value || [0, 0, 0, 0],
        curlStrength: overrides.curlStrength ?? config.curl,
        foam: overrides.foam ?? config.foam,
        time: overrides.time ?? performance.now() / 1000,
        dpr: overrides.dpr ?? Math.min(devicePixelRatio || 1, 2),
        tint: overrides.tint || [...currentTint(), 1],
      };
    }

    function writeParams(values) {
      if (paramsCursor >= PARAM_SLOTS) throw new Error("WebGPU parameter ring exhausted.");
      const offset = paramsCursor * PARAM_STRIDE;
      paramsCursor += 1;
      const raw = new ArrayBuffer(PARAM_SIZE);
      const u32 = new Uint32Array(raw);
      const f32 = new Float32Array(raw);
      u32[0] = values.size[0];
      u32[1] = values.size[1];
      u32[2] = values.count;
      u32[3] = values.mode;
      f32[4] = values.dt;
      f32[5] = values.dissipation;
      f32[6] = values.aspect;
      f32[7] = values.radius;
      f32[8] = values.point[0];
      f32[9] = values.point[1];
      f32[12] = values.value[0];
      f32[13] = values.value[1];
      f32[14] = values.value[2];
      f32[15] = values.value[3];
      f32[16] = values.curlStrength;
      f32[17] = values.foam;
      f32[18] = values.time;
      f32[19] = values.dpr;
      f32[20] = values.tint[0];
      f32[21] = values.tint[1];
      f32[22] = values.tint[2];
      f32[23] = values.tint[3];
      device.queue.writeBuffer(paramsBuffer, offset, raw);
      return offset;
    }

    const paramsWGSL = `
struct Params {
  size: vec2<u32>,
  count: u32,
  mode: u32,
  dt: f32,
  dissipation: f32,
  aspect: f32,
  radius: f32,
  point: vec2<f32>,
  padding0: vec2<f32>,
  value: vec4<f32>,
  curlStrength: f32,
  foam: f32,
  time: f32,
  dpr: f32,
  tint: vec4<f32>,
};`;

    const rgbaComputeWGSL = `${paramsWGSL}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var inputA: texture_2d<f32>;
@group(0) @binding(2) var inputB: texture_2d<f32>;
@group(0) @binding(3) var outputTex: texture_storage_2d<rgba16float, write>;

fn bounded(p: vec2<i32>, dims: vec2<i32>) -> vec2<i32> {
  return clamp(p, vec2<i32>(0), dims - vec2<i32>(1));
}

fn loadA(p: vec2<i32>, dims: vec2<i32>) -> vec4<f32> {
  return textureLoad(inputA, bounded(p, dims), 0);
}

fn loadB(p: vec2<i32>, dims: vec2<i32>) -> vec4<f32> {
  return textureLoad(inputB, bounded(p, dims), 0);
}

fn bilerpB(uv: vec2<f32>, dims: vec2<i32>) -> vec4<f32> {
  let position = uv * vec2<f32>(dims) - vec2<f32>(0.5);
  let base = vec2<i32>(floor(position));
  let fraction = fract(position);
  let v00 = loadB(base, dims);
  let v10 = loadB(base + vec2<i32>(1, 0), dims);
  let v01 = loadB(base + vec2<i32>(0, 1), dims);
  let v11 = loadB(base + vec2<i32>(1, 1), dims);
  return mix(mix(v00, v10, fraction.x), mix(v01, v11, fraction.x), fraction.y);
}

@compute @workgroup_size(8, 8)
fn advect(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let dims = vec2<i32>(params.size);
  let pixel = vec2<i32>(gid.xy);
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / vec2<f32>(params.size);
  let velocity = textureLoad(inputA, pixel, 0).xy;
  let previous = clamp(uv - params.dt * velocity, vec2<f32>(0.0), vec2<f32>(1.0));
  textureStore(outputTex, pixel, bilerpB(previous, dims) * params.dissipation);
}

@compute @workgroup_size(8, 8)
fn splat(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let pixel = vec2<i32>(gid.xy);
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / vec2<f32>(params.size);
  var delta = uv - params.point;
  delta.x *= params.aspect;
  let influence = exp(-dot(delta, delta) / params.radius);
  let base = textureLoad(inputA, pixel, 0);
  textureStore(outputTex, pixel, vec4<f32>(base.xyz + params.value.xyz * influence, max(base.w, influence)));
}

@compute @workgroup_size(8, 8)
fn vorticity(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let dims = vec2<i32>(params.size);
  let p = vec2<i32>(gid.xy);
  let l = abs(loadB(p - vec2<i32>(1, 0), dims).x);
  let r = abs(loadB(p + vec2<i32>(1, 0), dims).x);
  let b = abs(loadB(p - vec2<i32>(0, 1), dims).x);
  let t = abs(loadB(p + vec2<i32>(0, 1), dims).x);
  let c = loadB(p, dims).x;
  var force = 0.5 * vec2<f32>(t - b, r - l);
  force /= length(force) + 0.0001;
  force *= params.curlStrength * c;
  force.y *= -1.0;
  let velocity = clamp(loadA(p, dims).xy + force * params.dt, vec2<f32>(-4.0), vec2<f32>(4.0));
  textureStore(outputTex, p, vec4<f32>(velocity, 0.0, 1.0));
}

@compute @workgroup_size(8, 8)
fn gradientSubtract(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let dims = vec2<i32>(params.size);
  let p = vec2<i32>(gid.xy);
  let l = loadA(p - vec2<i32>(1, 0), dims).x;
  let r = loadA(p + vec2<i32>(1, 0), dims).x;
  let b = loadA(p - vec2<i32>(0, 1), dims).x;
  let t = loadA(p + vec2<i32>(0, 1), dims).x;
  let velocity = loadB(p, dims).xy - 0.5 * vec2<f32>(r - l, t - b);
  textureStore(outputTex, p, vec4<f32>(velocity, 0.0, 1.0));
}

fn seedInfluence(uv: vec2<f32>, index: u32) -> f32 {
  let n = f32(index) / 23.0;
  let angle = n * 11.9 + 0.4;
  let center = vec2<f32>(0.62 + cos(angle) * (0.1 + n * 0.15), 0.5 + sin(angle) * (0.18 + n * 0.12));
  var delta = uv - center;
  delta.x *= params.aspect;
  return exp(-dot(delta, delta) / (0.008 + f32(index % 4u) * 0.0018));
}

@compute @workgroup_size(8, 8)
fn seedVelocity(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / vec2<f32>(params.size);
  var velocity = vec2<f32>(0.0);
  for (var i: u32 = 0u; i < 24u; i += 1u) {
    let n = f32(i) / 23.0;
    let angle = n * 11.9 + 0.4;
    let tangent = angle + 1.5707963;
    velocity += vec2<f32>(cos(tangent), sin(tangent)) * (0.22 + sin(n * 3.14159) * 0.48) * seedInfluence(uv, i);
  }
  textureStore(outputTex, vec2<i32>(gid.xy), vec4<f32>(velocity, 0.0, 1.0));
}

@compute @workgroup_size(8, 8)
fn seedDye(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / vec2<f32>(params.size);
  var density = 0.0;
  for (var i: u32 = 0u; i < 24u; i += 1u) { density += seedInfluence(uv, i) * (0.23 + 0.25 * (1.0 - f32(i) / 23.0)); }
  let color = params.tint.xyz * density + vec3<f32>(0.03, 0.12, 0.14) * density;
  textureStore(outputTex, vec2<i32>(gid.xy), vec4<f32>(color, clamp(density, 0.0, 1.0)));
}`;

    const scalarComputeWGSL = `${paramsWGSL}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var inputA: texture_2d<f32>;
@group(0) @binding(2) var inputB: texture_2d<f32>;
@group(0) @binding(3) var outputTex: texture_storage_2d<r32float, write>;

fn bounded(p: vec2<i32>, dims: vec2<i32>) -> vec2<i32> { return clamp(p, vec2<i32>(0), dims - vec2<i32>(1)); }
fn loadA(p: vec2<i32>, dims: vec2<i32>) -> vec4<f32> { return textureLoad(inputA, bounded(p, dims), 0); }
fn loadB(p: vec2<i32>, dims: vec2<i32>) -> vec4<f32> { return textureLoad(inputB, bounded(p, dims), 0); }

@compute @workgroup_size(8, 8)
fn curl(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let dims = vec2<i32>(params.size);
  let p = vec2<i32>(gid.xy);
  let l = loadA(p - vec2<i32>(1, 0), dims).y;
  let r = loadA(p + vec2<i32>(1, 0), dims).y;
  let b = loadA(p - vec2<i32>(0, 1), dims).x;
  let t = loadA(p + vec2<i32>(0, 1), dims).x;
  textureStore(outputTex, p, vec4<f32>(0.5 * (r - l - t + b), 0.0, 0.0, 1.0));
}

@compute @workgroup_size(8, 8)
fn divergence(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let dims = vec2<i32>(params.size);
  let p = vec2<i32>(gid.xy);
  let l = loadA(p - vec2<i32>(1, 0), dims).xy;
  let r = loadA(p + vec2<i32>(1, 0), dims).xy;
  let b = loadA(p - vec2<i32>(0, 1), dims).xy;
  let t = loadA(p + vec2<i32>(0, 1), dims).xy;
  textureStore(outputTex, p, vec4<f32>(0.5 * (r.x - l.x + t.y - b.y), 0.0, 0.0, 1.0));
}

@compute @workgroup_size(8, 8)
fn pressure(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let dims = vec2<i32>(params.size);
  let p = vec2<i32>(gid.xy);
  let l = loadA(p - vec2<i32>(1, 0), dims).x;
  let r = loadA(p + vec2<i32>(1, 0), dims).x;
  let b = loadA(p - vec2<i32>(0, 1), dims).x;
  let t = loadA(p + vec2<i32>(0, 1), dims).x;
  let div = loadB(p, dims).x;
  textureStore(outputTex, p, vec4<f32>((l + r + b + t - div) * 0.25, 0.0, 0.0, 1.0));
}

@compute @workgroup_size(8, 8)
fn decay(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  let p = vec2<i32>(gid.xy);
  textureStore(outputTex, p, vec4<f32>(textureLoad(inputA, p, 0).x * params.dissipation, 0.0, 0.0, 1.0));
}

@compute @workgroup_size(8, 8)
fn clearScalar(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.size.x || gid.y >= params.size.y) { return; }
  textureStore(outputTex, vec2<i32>(gid.xy), vec4<f32>(0.0));
}`;

    const particleComputeWGSL = `${paramsWGSL}
struct Particle { position: vec2<f32>, life: f32, seed: f32 };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(2) var velocityTex: texture_2d<f32>;

fn hash(n: f32) -> f32 { return fract(sin(n) * 43758.5453123); }

@compute @workgroup_size(256)
fn updateParticles(@builtin(global_invocation_id) gid: vec3<u32>) {
  let index = gid.x;
  if (index >= params.count) { return; }
  var particle = particles[index];
  let dims = vec2<i32>(textureDimensions(velocityTex));
  let coordinate = clamp(vec2<i32>(particle.position * vec2<f32>(dims)), vec2<i32>(0), dims - vec2<i32>(1));
  let velocity = textureLoad(velocityTex, coordinate, 0).xy;
  let drift = vec2<f32>(sin(particle.position.y * 23.0 + params.time * 0.17 + particle.seed), cos(particle.position.x * 19.0 - params.time * 0.13 + particle.seed)) * 0.00025;
  particle.position += velocity * params.dt + drift;
  particle.life -= params.dt * (0.008 + hash(particle.seed) * 0.012);
  let escaped = any(particle.position < vec2<f32>(-0.02)) || any(particle.position > vec2<f32>(1.02));
  if (particle.life <= 0.0 || escaped) {
    let seed = particle.seed + floor(params.time * 0.31) + 1.0;
    particle.position = vec2<f32>(hash(seed * 1.13), hash(seed * 2.71));
    particle.life = 0.65 + hash(seed * 4.17) * 0.35;
  }
  particles[index] = particle;
}`;

    const fluidRenderWGSL = `${paramsWGSL}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var dyeTex: texture_2d<f32>;
@group(0) @binding(2) var velocityTex: texture_2d<f32>;
@group(0) @binding(3) var curlTex: texture_2d<f32>;
@group(0) @binding(4) var fluidSampler: sampler;

struct VertexOut { @builtin(position) position: vec4<f32>, @location(0) uv: vec2<f32> };

@vertex fn vertexMain(@builtin(vertex_index) index: u32) -> VertexOut {
  let positions = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var out: VertexOut;
  out.position = vec4<f32>(positions[index], 0.0, 1.0);
  out.uv = positions[index] * 0.5 + vec2<f32>(0.5);
  return out;
}

fn luminance(color: vec3<f32>) -> f32 { return dot(color, vec3<f32>(0.299, 0.587, 0.114)); }

@fragment fn fragmentMain(in: VertexOut) -> @location(0) vec4<f32> {
  let dims = vec2<f32>(textureDimensions(dyeTex));
  let texel = 1.0 / dims;
  let detail = f32(params.mode) / 9.0;
  let dye = max(textureSample(dyeTex, fluidSampler, in.uv).rgb, vec3<f32>(0.0));
  let density = luminance(dye);
  let l = luminance(textureSample(dyeTex, fluidSampler, in.uv - vec2<f32>(texel.x, 0.0)).rgb);
  let r = luminance(textureSample(dyeTex, fluidSampler, in.uv + vec2<f32>(texel.x, 0.0)).rgb);
  let b = luminance(textureSample(dyeTex, fluidSampler, in.uv - vec2<f32>(0.0, texel.y)).rgb);
  let t = luminance(textureSample(dyeTex, fluidSampler, in.uv + vec2<f32>(0.0, texel.y)).rgb);
  let normalStrength = 3.4 + detail * 3.1;
  let normal = normalize(vec3<f32>((l - r) * normalStrength, (b - t) * normalStrength, 0.18));
  let lightDirection = normalize(vec3<f32>(-0.35, 0.55, 0.9));
  let diffuse = max(dot(normal, lightDirection), 0.0);
  let specular = pow(max(dot(reflect(-lightDirection, normal), vec3<f32>(0.0, 0.0, 1.0)), 0.0), 32.0 + detail * 34.0);
  let velocity = textureSample(velocityTex, fluidSampler, in.uv).xy;
  let speed = length(velocity);
  let curlDims = vec2<i32>(textureDimensions(curlTex));
  let curlCoord = clamp(vec2<i32>(in.uv * vec2<f32>(curlDims)), vec2<i32>(0), curlDims - vec2<i32>(1));
  let curl = abs(textureLoad(curlTex, curlCoord, 0).x);
  let causticFrequency = 1.0 + detail * 1.7;
  var caustic = sin((in.uv.x * 1.25 + in.uv.y) * 47.0 * causticFrequency + params.time * 1.1);
  caustic *= sin((in.uv.x - in.uv.y * 1.4) * 31.0 * causticFrequency - params.time * 0.7);
  caustic = smoothstep(0.45, 1.0, caustic) * density;
  let edge = length(vec2<f32>(r - l, t - b));
  let foamField = density * 0.34 + curl * 0.075 + speed * 0.17 + edge * 2.0;
  let broken = sin(in.uv.x * (283.0 + detail * 417.0) + sin(in.uv.y * (119.0 + detail * 211.0)) + params.time * 2.0) * 0.08;
  let foam = smoothstep(0.19 + broken, 0.74, foamField) * params.foam;
  var color = vec3<f32>(0.008, 0.035, 0.043) + params.tint.xyz * 0.012;
  color += dye * (0.4 + diffuse * 1.35);
  color += params.tint.xyz * density * 0.2;
  color += vec3<f32>(0.22, 0.72, 0.75) * caustic * 0.11;
  color += vec3<f32>(0.72, 0.98, 1.0) * specular * min(1.0, density * 1.7);
  color = mix(color, vec3<f32>(0.72, 0.94, 0.96), clamp(foam * 0.68, 0.0, 0.82));
  let vignette = 1.0 - smoothstep(0.32, 0.86, length((in.uv - vec2<f32>(0.5)) * vec2<f32>(0.72, 1.0)));
  color *= 0.62 + vignette * 0.45;
  return vec4<f32>(color, 1.0);
}`;

    const particleRenderWGSL = `${paramsWGSL}
struct Particle { position: vec2<f32>, life: f32, seed: f32 };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;
@group(0) @binding(2) var dyeTex: texture_2d<f32>;
@group(0) @binding(3) var velocityTex: texture_2d<f32>;
@group(0) @binding(4) var curlTex: texture_2d<f32>;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) local: vec2<f32>,
  @location(1) alpha: f32,
  @location(2) foam: f32,
  @location(3) color: vec3<f32>,
};

@vertex fn vertexMain(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> VertexOut {
  let corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
    vec2<f32>(-1.0, 1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0)
  );
  let particle = particles[instanceIndex];
  let dyeDims = vec2<i32>(textureDimensions(dyeTex));
  let coordinate = clamp(vec2<i32>(particle.position * vec2<f32>(dyeDims)), vec2<i32>(0), dyeDims - vec2<i32>(1));
  let dye = max(textureLoad(dyeTex, coordinate, 0).rgb, vec3<f32>(0.0));
  let density = dot(dye, vec3<f32>(0.299, 0.587, 0.114));
  let speed = length(textureLoad(velocityTex, coordinate, 0).xy);
  let curl = abs(textureLoad(curlTex, coordinate, 0).x);
  let foam = smoothstep(0.08, 0.82, curl * 0.085 + speed * 0.15 + density * 0.22) * params.foam;
  let border = smoothstep(0.005, 0.045, min(min(particle.position.x, 1.0 - particle.position.x), min(particle.position.y, 1.0 - particle.position.y)));
  let densityCompensation = clamp(sqrt(300000.0 / max(1.0, f32(params.count))), 0.26, 1.0);
  let alpha = (smoothstep(0.018, 0.24, density) * 0.18 + foam * 0.42) * particle.life * border * (0.52 + densityCompensation * 0.48);
  let tierSharpness = max(0.58, 1.0 - f32(params.mode) * 0.046);
  let pointSize = (0.78 + foam * 2.65 + min(speed, 1.0) * 0.52) * params.dpr * tierSharpness;
  let corner = corners[vertexIndex];
  let clip = particle.position * 2.0 - vec2<f32>(1.0);
  let offset = corner * vec2<f32>(pointSize * 2.0 / f32(params.size.x), pointSize * 2.0 / f32(params.size.y));
  var out: VertexOut;
  out.position = vec4<f32>(clip + offset, 0.0, 1.0);
  out.local = corner;
  out.alpha = alpha;
  out.foam = foam;
  out.color = mix(params.tint.xyz * 0.78, vec3<f32>(0.76, 0.97, 1.0), foam);
  return out;
}

@fragment fn fragmentMain(in: VertexOut) -> @location(0) vec4<f32> {
  let distance = length(in.local);
  if (distance > 1.0) { discard; }
  let drop = smoothstep(1.0, 0.1, distance);
  let core = smoothstep(0.44, 0.0, distance);
  let color = mix(in.color, vec3<f32>(0.9, 1.0, 1.0), core * 0.7 + in.foam * 0.55);
  return vec4<f32>(color, drop * in.alpha);
}`;

    const rgbaLayout = device.createBindGroupLayout({
      label: "RGBA compute layout",
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: PARAM_SIZE } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "rgba16float" } },
      ],
    });
    const scalarLayout = device.createBindGroupLayout({
      label: "Scalar compute layout",
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: PARAM_SIZE } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, storageTexture: { access: "write-only", format: "r32float" } },
      ],
    });
    const particleComputeLayout = device.createBindGroupLayout({
      label: "Particle compute layout",
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: PARAM_SIZE } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } },
      ],
    });
    const fluidRenderLayout = device.createBindGroupLayout({
      label: "Fluid render layout",
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: PARAM_SIZE } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      ],
    });
    const particleRenderLayout = device.createBindGroupLayout({
      label: "Particle render layout",
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: PARAM_SIZE } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, texture: { sampleType: "unfilterable-float" } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, texture: { sampleType: "unfilterable-float" } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, texture: { sampleType: "unfilterable-float" } },
      ],
    });

    const rgbaModule = device.createShaderModule({ label: "Fluid RGBA compute", code: rgbaComputeWGSL });
    const scalarModule = device.createShaderModule({ label: "Fluid scalar compute", code: scalarComputeWGSL });
    const particleComputeModule = device.createShaderModule({ label: "Particle compute", code: particleComputeWGSL });
    const fluidRenderModule = device.createShaderModule({ label: "Fluid render", code: fluidRenderWGSL });
    const particleRenderModule = device.createShaderModule({ label: "Particle render", code: particleRenderWGSL });

    const rgbaPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [rgbaLayout] });
    const scalarPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [scalarLayout] });
    const particleComputePipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [particleComputeLayout] });
    const fluidRenderPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [fluidRenderLayout] });
    const particleRenderPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [particleRenderLayout] });

    function computePipeline(label, layout, module, entryPoint) {
      return device.createComputePipeline({ label, layout, compute: { module, entryPoint } });
    }

    const pipelines = {
      advect: computePipeline("Advection", rgbaPipelineLayout, rgbaModule, "advect"),
      splat: computePipeline("Splat", rgbaPipelineLayout, rgbaModule, "splat"),
      vorticity: computePipeline("Vorticity", rgbaPipelineLayout, rgbaModule, "vorticity"),
      gradient: computePipeline("Gradient subtract", rgbaPipelineLayout, rgbaModule, "gradientSubtract"),
      seedVelocity: computePipeline("Seed velocity", rgbaPipelineLayout, rgbaModule, "seedVelocity"),
      seedDye: computePipeline("Seed dye", rgbaPipelineLayout, rgbaModule, "seedDye"),
      curl: computePipeline("Curl", scalarPipelineLayout, scalarModule, "curl"),
      divergence: computePipeline("Divergence", scalarPipelineLayout, scalarModule, "divergence"),
      pressure: computePipeline("Pressure", scalarPipelineLayout, scalarModule, "pressure"),
      pressureDecay: computePipeline("Pressure decay", scalarPipelineLayout, scalarModule, "decay"),
      clearScalar: computePipeline("Clear scalar", scalarPipelineLayout, scalarModule, "clearScalar"),
      particleUpdate: computePipeline("Particle update", particleComputePipelineLayout, particleComputeModule, "updateParticles"),
    };

    pipelines.fluidRender = device.createRenderPipeline({
      label: "Fluid surface render",
      layout: fluidRenderPipelineLayout,
      vertex: { module: fluidRenderModule, entryPoint: "vertexMain" },
      fragment: { module: fluidRenderModule, entryPoint: "fragmentMain", targets: [{ format: canvasFormat }] },
      primitive: { topology: "triangle-list" },
    });
    pipelines.particleRender = device.createRenderPipeline({
      label: "Particle droplet render",
      layout: particleRenderPipelineLayout,
      vertex: { module: particleRenderModule, entryPoint: "vertexMain" },
      fragment: {
        module: particleRenderModule,
        entryPoint: "fragmentMain",
        targets: [{
          format: canvasFormat,
          blend: {
            color: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" },
            alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
          },
        }],
      },
      primitive: { topology: "triangle-list" },
    });

    const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    const particleBuffer = device.createBuffer({
      label: `${MAX_PARTICLE_COUNT.toLocaleString()} fluid particle capacity`,
      size: MAX_PARTICLE_COUNT * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    let initializedParticleCount = 0;

    function seedParticleRange(start, end) {
      const count = Math.max(0, end - start);
      if (!count) return;
      const data = new Float32Array(count * 4);
      for (let i = 0; i < count; i += 1) {
        const offset = i * 4;
        const particleIndex = start + i;
        data[offset] = Math.random();
        data[offset + 1] = Math.random();
        data[offset + 2] = 0.55 + Math.random() * 0.45;
        data[offset + 3] = Math.random() * 10000 + particleIndex * 0.017;
      }
      device.queue.writeBuffer(particleBuffer, start * 16, data);
    }

    function ensureParticleCount(count) {
      if (count <= initializedParticleCount) return;
      seedParticleRange(initializedParticleCount, count);
      initializedParticleCount = count;
    }

    function resetParticles() {
      seedParticleRange(0, config.particleCount);
      initializedParticleCount = Math.max(initializedParticleCount, config.particleCount);
    }

    function createTexture(label, width, height, format) {
      const texture = device.createTexture({
        label,
        size: [width, height],
        format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
      });
      return { texture, view: texture.createView() };
    }

    function createDouble(label, width, height, format) {
      const items = [
        createTexture(`${label} A`, width, height, format),
        createTexture(`${label} B`, width, height, format),
      ];
      return {
        items,
        index: 0,
        read() { return this.items[this.index]; },
        write() { return this.items[1 - this.index]; },
        swap() { this.index = 1 - this.index; },
      };
    }

    function createRgbaBindGroup(a, b, output) {
      return device.createBindGroup({
        layout: rgbaLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer, size: PARAM_SIZE } },
          { binding: 1, resource: a.view },
          { binding: 2, resource: b.view },
          { binding: 3, resource: output.view },
        ],
      });
    }

    function createScalarBindGroup(a, b, output) {
      return device.createBindGroup({
        layout: scalarLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer, size: PARAM_SIZE } },
          { binding: 1, resource: a.view },
          { binding: 2, resource: b.view },
          { binding: 3, resource: output.view },
        ],
      });
    }

    let resources = null;

    function createResources() {
      const tier = qualityTiers[config.qualityIndex];
      const aspect = canvas.width / Math.max(1, canvas.height);
      const physicalResolution = Math.min(tier.resolution, MAX_PHYSICAL_RESOLUTION);
      const width = aspect >= 1 ? physicalResolution : Math.max(72, Math.round(physicalResolution * aspect));
      const height = aspect >= 1 ? Math.max(72, Math.round(physicalResolution / aspect)) : physicalResolution;
      const logicalWidth = aspect >= 1 ? tier.resolution : Math.max(72, Math.round(tier.resolution * aspect));
      const logicalHeight = aspect >= 1 ? Math.max(72, Math.round(tier.resolution / aspect)) : tier.resolution;
      const tileColumns = Math.max(1, Math.ceil(logicalWidth / width));
      const tileRows = Math.max(1, Math.ceil(logicalHeight / height));
      const velocity = createDouble("Velocity", width, height, "rgba16float");
      const dye = createDouble("Dye", width, height, "rgba16float");
      const pressure = createDouble("Pressure", width, height, "r32float");
      const divergence = createTexture("Divergence", width, height, "r32float");
      const curl = createTexture("Curl", width, height, "r32float");
      const dummy = createTexture("Dummy compute input", 1, 1, "rgba16float");
      const result = {
        width,
        height,
        logicalWidth,
        logicalHeight,
        tileColumns,
        tileRows,
        virtual: tileColumns > 1 || tileRows > 1,
        velocity,
        dye,
        pressure,
        divergence,
        curl,
        dummy,
        bindings: {},
      };

      const rgbaPairs = (field) => [0, 1].map((i) => createRgbaBindGroup(field.items[i], dummy, field.items[1 - i]));
      result.bindings.splatVelocity = rgbaPairs(velocity);
      result.bindings.splatDye = rgbaPairs(dye);
      result.bindings.advectVelocity = [0, 1].map((i) => createRgbaBindGroup(velocity.items[i], velocity.items[i], velocity.items[1 - i]));
      result.bindings.advectDye = [0, 1].map((vi) => [0, 1].map((di) => createRgbaBindGroup(velocity.items[vi], dye.items[di], dye.items[1 - di])));
      result.bindings.curl = [0, 1].map((i) => createScalarBindGroup(velocity.items[i], dummy, curl));
      result.bindings.vorticity = [0, 1].map((i) => createRgbaBindGroup(velocity.items[i], curl, velocity.items[1 - i]));
      result.bindings.divergence = [0, 1].map((i) => createScalarBindGroup(velocity.items[i], dummy, divergence));
      result.bindings.pressureDecay = [0, 1].map((i) => createScalarBindGroup(pressure.items[i], dummy, pressure.items[1 - i]));
      result.bindings.pressure = [0, 1].map((i) => createScalarBindGroup(pressure.items[i], divergence, pressure.items[1 - i]));
      result.bindings.gradient = [0, 1].map((pi) => [0, 1].map((vi) => createRgbaBindGroup(pressure.items[pi], velocity.items[vi], velocity.items[1 - vi])));
      result.bindings.seedVelocity = createRgbaBindGroup(dummy, dummy, velocity.items[0]);
      result.bindings.seedDye = createRgbaBindGroup(dummy, dummy, dye.items[0]);
      result.bindings.clearPressure = pressure.items.map((item) => createScalarBindGroup(dummy, dummy, item));
      result.bindings.clearDivergence = createScalarBindGroup(dummy, dummy, divergence);
      result.bindings.clearCurl = createScalarBindGroup(dummy, dummy, curl);
      result.bindings.particleUpdate = [0, 1].map((i) => device.createBindGroup({
        layout: particleComputeLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer, size: PARAM_SIZE } },
          { binding: 1, resource: { buffer: particleBuffer } },
          { binding: 2, resource: velocity.items[i].view },
        ],
      }));
      result.bindings.fluidRender = [0, 1].map((di) => [0, 1].map((vi) => device.createBindGroup({
        layout: fluidRenderLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer, size: PARAM_SIZE } },
          { binding: 1, resource: dye.items[di].view },
          { binding: 2, resource: velocity.items[vi].view },
          { binding: 3, resource: curl.view },
          { binding: 4, resource: sampler },
        ],
      })));
      result.bindings.particleRender = [0, 1].map((di) => [0, 1].map((vi) => device.createBindGroup({
        layout: particleRenderLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer, size: PARAM_SIZE } },
          { binding: 1, resource: { buffer: particleBuffer } },
          { binding: 2, resource: dye.items[di].view },
          { binding: 3, resource: velocity.items[vi].view },
          { binding: 4, resource: curl.view },
        ],
      })));
      return result;
    }

    function destroyResources(target) {
      if (!target) return;
      [target.velocity, target.dye, target.pressure].forEach((field) => field.items.forEach((item) => item.texture.destroy()));
      [target.divergence, target.curl, target.dummy].forEach((item) => item.texture.destroy());
    }

    function encodeCompute(encoder, pipeline, bindGroup, values, dispatch = null) {
      const offset = writeParams(values);
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup, [offset]);
      if (dispatch) pass.dispatchWorkgroups(dispatch[0], dispatch[1] || 1, dispatch[2] || 1);
      else pass.dispatchWorkgroups(Math.ceil(values.size[0] / 8), Math.ceil(values.size[1] / 8));
      pass.end();
    }

    function seedFluid(resetParticleState = false) {
      paramsCursor = 0;
      resources.velocity.index = 0;
      resources.dye.index = 0;
      resources.pressure.index = 0;
      const values = makeParams({ size: [resources.width, resources.height] });
      const encoder = device.createCommandEncoder({ label: "Seed fluid" });
      encodeCompute(encoder, pipelines.seedVelocity, resources.bindings.seedVelocity, values);
      encodeCompute(encoder, pipelines.seedDye, resources.bindings.seedDye, values);
      resources.bindings.clearPressure.forEach((group) => encodeCompute(encoder, pipelines.clearScalar, group, values));
      encodeCompute(encoder, pipelines.clearScalar, resources.bindings.clearDivergence, values);
      encodeCompute(encoder, pipelines.clearScalar, resources.bindings.clearCurl, values);
      device.queue.submit([encoder.finish()]);
      if (resetParticleState) resetParticles();
    }

    function rebuildResources() {
      const previousResources = resources;
      const nextResources = createResources();
      resources = nextResources;
      destroyResources(previousResources);
      gridValue.textContent = resources.virtual
        ? `${qualityTiers[config.qualityIndex].name} · ${resources.tileColumns}×${resources.tileRows} VIRTUAL`
        : `${resources.width}×${resources.height}`;
      seedFluid(false);
    }

    resetParticles();

    let lastCanvasWidth = 0;
    let lastCanvasHeight = 0;
    function resizeCanvas(force = false) {
      const dpr = Math.min(devicePixelRatio || 1, isCompact ? 1.5 : 2);
      const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (!force && width === lastCanvasWidth && height === lastCanvasHeight) return false;
      canvas.width = width;
      canvas.height = height;
      lastCanvasWidth = width;
      lastCanvasHeight = height;
      rebuildResources();
      return true;
    }

    resizeCanvas(true);

    const splatQueue = [];
    const pointer = { id: null, down: false, lastX: 0.5, lastY: 0.5, lastTime: 0 };
    function pointerPosition(event) {
      const rect = canvas.getBoundingClientRect();
      return { x: (event.clientX - rect.left) / Math.max(1, rect.width), y: 1 - (event.clientY - rect.top) / Math.max(1, rect.height) };
    }

    canvas.addEventListener("pointerdown", (event) => {
      const position = pointerPosition(event);
      pointer.id = event.pointerId;
      pointer.down = true;
      pointer.lastX = position.x;
      pointer.lastY = position.y;
      pointer.lastTime = performance.now();
      canvas.setPointerCapture(event.pointerId);
      const color = palettes[config.palette][Math.floor(Math.random() * 3)].map((value) => value * 0.42);
      splatQueue.push({ ...position, dx: 0, dy: 0.22, color, radius: 0.0018 });
    });

    canvas.addEventListener("pointermove", (event) => {
      if (!pointer.down || event.pointerId !== pointer.id) return;
      const position = pointerPosition(event);
      const now = performance.now();
      const elapsed = Math.max(8, now - pointer.lastTime);
      const dx = (position.x - pointer.lastX) * (1000 / elapsed) * config.force * 1.7;
      const dy = (position.y - pointer.lastY) * (1000 / elapsed) * config.force * 1.7;
      const color = palettes[config.palette][splatQueue.length % 3].map((value) => value * 0.18);
      splatQueue.push({ ...position, dx, dy, color, radius: 0.001 + config.force * 0.0008 });
      pointer.lastX = position.x;
      pointer.lastY = position.y;
      pointer.lastTime = now;
    });

    function releasePointer(event) {
      if (event.pointerId !== pointer.id) return;
      pointer.down = false;
      pointer.id = null;
    }
    canvas.addEventListener("pointerup", releasePointer);
    canvas.addEventListener("pointercancel", releasePointer);

    function encodeSplat(encoder, splat) {
      const size = [resources.width, resources.height];
      let index = resources.velocity.index;
      encodeCompute(encoder, pipelines.splat, resources.bindings.splatVelocity[index], makeParams({ size, point: [splat.x, splat.y], radius: splat.radius, value: [splat.dx, splat.dy, 0, 0] }));
      resources.velocity.swap();
      index = resources.dye.index;
      encodeCompute(encoder, pipelines.splat, resources.bindings.splatDye[index], makeParams({ size, point: [splat.x, splat.y], radius: splat.radius, value: [...splat.color, 0] }));
      resources.dye.swap();
    }

    function encodeSimulation(encoder, dt, time) {
      const size = [resources.width, resources.height];
      let index = resources.velocity.index;
      encodeCompute(encoder, pipelines.advect, resources.bindings.advectVelocity[index], makeParams({ size, dt, dissipation: Math.pow(config.velocityDissipation, dt * 60), time }));
      resources.velocity.swap();

      encodeCompute(encoder, pipelines.advect, resources.bindings.advectDye[resources.velocity.index][resources.dye.index], makeParams({ size, dt, dissipation: Math.pow(config.dyeDissipation, dt * 60), time }));
      resources.dye.swap();

      encodeCompute(encoder, pipelines.curl, resources.bindings.curl[resources.velocity.index], makeParams({ size, dt, time }));
      index = resources.velocity.index;
      encodeCompute(encoder, pipelines.vorticity, resources.bindings.vorticity[index], makeParams({ size, dt, curlStrength: config.curl, time }));
      resources.velocity.swap();

      encodeCompute(encoder, pipelines.divergence, resources.bindings.divergence[resources.velocity.index], makeParams({ size, dt, time }));
      index = resources.pressure.index;
      encodeCompute(encoder, pipelines.pressureDecay, resources.bindings.pressureDecay[index], makeParams({ size, dt, dissipation: 0.8, time }));
      resources.pressure.swap();
      for (let i = 0; i < config.pressureIterations; i += 1) {
        index = resources.pressure.index;
        encodeCompute(encoder, pipelines.pressure, resources.bindings.pressure[index], makeParams({ size, dt, time }));
        resources.pressure.swap();
      }

      index = resources.velocity.index;
      encodeCompute(encoder, pipelines.gradient, resources.bindings.gradient[resources.pressure.index][index], makeParams({ size, dt, time }));
      resources.velocity.swap();

      const particleParams = makeParams({ size, count: config.particleCount, dt, time });
      encodeCompute(encoder, pipelines.particleUpdate, resources.bindings.particleUpdate[resources.velocity.index], particleParams, [Math.ceil(config.particleCount / 256), 1, 1]);
    }

    function encodeRender(encoder, time) {
      const targetView = context.getCurrentTexture().createView();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: targetView, loadOp: "clear", storeOp: "store", clearValue: { r: 0.005, g: 0.02, b: 0.024, a: 1 } }],
      });
      const fluidOffset = writeParams(makeParams({ size: [resources.width, resources.height], time }));
      pass.setPipeline(pipelines.fluidRender);
      pass.setBindGroup(0, resources.bindings.fluidRender[resources.dye.index][resources.velocity.index], [fluidOffset]);
      pass.draw(3);
      const particleOffset = writeParams(makeParams({ size: [canvas.width, canvas.height], time }));
      pass.setPipeline(pipelines.particleRender);
      pass.setBindGroup(0, resources.bindings.particleRender[resources.dye.index][resources.velocity.index], [particleOffset]);
      pass.draw(6, config.particleCount);
      pass.end();
    }

    let lastFrame = performance.now();
    let fpsAccumulator = 0;
    let fpsFrames = 0;
    let fpsTimestamp = lastFrame;
    let slowSamples = 0;
    let lastAmbientSplat = 0;
    let gpuFramePending = false;
    let pausedFrameDrawn = false;

    function syncQualityUi(index) {
      const tier = qualityTiers[index];
      qualityControl.value = index;
      qualityControl.style.setProperty("--value", `${(index / (qualityTiers.length - 1)) * 100}%`);
      qualityOutput.textContent = tier.name;
      qualityOutput.setAttribute("aria-label", `QUALITY ${tier.name}`);
      qualityControl.closest(".quality-control")?.classList.toggle("is-ultra", index >= 4);
      pressureValue.textContent = tier.pressure;
      const particleMillions = tier.particles / 1000000;
      qualityLabel.textContent = `${tier.name} / ${particleMillions.toFixed(particleMillions >= 1 ? 1 : 2).replace(/\.0$/, "")}M`;
    }

    function applyQuality(index, userInitiated = true) {
      const nextIndex = Math.max(0, Math.min(qualityTiers.length - 1, Number(index)));
      const tier = qualityTiers[nextIndex];
      config.qualityIndex = nextIndex;
      config.pressureIterations = tier.pressure;
      config.particleCount = tier.particles;
      if (userInitiated) config.userQualityLocked = true;
      ensureParticleCount(config.particleCount);
      syncQualityUi(nextIndex);
      particleValue.textContent = config.particleCount.toLocaleString();
      rebuildResources();
      pausedFrameDrawn = false;
      statusLabel.textContent = resources.virtual
        ? `${tier.name} WEBGPU · ${resources.tileColumns}×${resources.tileRows} VIRTUAL TILES`
        : `${tier.name} WEBGPU ACTIVE`;
      setTimeout(() => { if (!config.paused) statusLabel.textContent = "WEBGPU COMPUTE LIVE"; }, 1000);
    }

    function adaptiveQuality(fps) {
      if (config.userQualityLocked) return;
      if (fps < 42) slowSamples += 1;
      else slowSamples = Math.max(0, slowSamples - 1);
      if (slowSamples >= 3 && config.qualityIndex > 0) {
        applyQuality(config.qualityIndex - 1, false);
        slowSamples = 0;
      }
    }

    function frame(now) {
      if (config.qualityIndex >= 7 && gpuFramePending) {
        requestAnimationFrame(frame);
        return;
      }
      if (config.paused && pausedFrameDrawn) {
        requestAnimationFrame(frame);
        return;
      }
      resizeCanvas();
      const dt = Math.min(0.023, Math.max(0.001, (now - lastFrame) / 1000));
      const time = now / 1000;
      lastFrame = now;
      paramsCursor = 0;
      const encoder = device.createCommandEncoder({ label: "Fluid frame" });

      if (!config.paused) {
        let processed = 0;
        while (splatQueue.length && processed < 6) {
          encodeSplat(encoder, splatQueue.shift());
          processed += 1;
        }
        if (!pointer.down && !reducedMotion && now - lastAmbientSplat > 920) {
          lastAmbientSplat = now;
          const phase = time * 0.34;
          const color = palettes[config.palette][Math.floor(time) % 3].map((value) => value * 0.07);
          encodeSplat(encoder, { x: 0.68 + Math.sin(phase * 1.3) * 0.14, y: 0.5 + Math.cos(phase * 0.9) * 0.19, dx: Math.cos(phase) * 0.11, dy: Math.sin(phase * 1.2) * 0.11, color, radius: 0.0024 });
        }
        encodeSimulation(encoder, dt, time);
      }
      encodeRender(encoder, time);
      device.queue.submit([encoder.finish()]);
      if (config.qualityIndex >= 7) {
        gpuFramePending = true;
        device.queue.onSubmittedWorkDone()
          .then(() => { gpuFramePending = false; })
          .catch((error) => {
            gpuFramePending = false;
            showWebGPUError(error.message || "The WebGPU queue stopped responding.");
          });
      }
      if (config.paused) pausedFrameDrawn = true;

      fpsAccumulator += 1 / dt;
      fpsFrames += 1;
      if (now - fpsTimestamp > 650) {
        const fps = Math.round(fpsAccumulator / fpsFrames);
        fpsValue.textContent = Math.min(99, fps);
        adaptiveQuality(fps);
        fpsAccumulator = 0;
        fpsFrames = 0;
        fpsTimestamp = now;
      }
      requestAnimationFrame(frame);
    }

    function updateRange(input, output, callback) {
      const sync = () => {
        input.style.setProperty("--value", `${input.value}%`);
        output.textContent = `${input.value}%`;
        callback(Number(input.value) / 100);
      };
      input.addEventListener("input", sync);
      sync();
    }

    updateRange(document.querySelector("#force-control"), document.querySelector("#force-output"), (value) => { config.force = value; });
    updateRange(document.querySelector("#vorticity-control"), document.querySelector("#vorticity-output"), (value) => { config.curl = reducedMotion ? value * 12 : 5 + value * 42; });
    updateRange(document.querySelector("#foam-control"), document.querySelector("#foam-output"), (value) => { config.foam = value; });

    qualityControl.addEventListener("input", () => {
      const previewIndex = Number(qualityControl.value);
      qualityControl.style.setProperty("--value", `${(previewIndex / (qualityTiers.length - 1)) * 100}%`);
      qualityOutput.textContent = qualityTiers[previewIndex].name;
      qualityOutput.setAttribute("aria-label", `QUALITY ${qualityTiers[previewIndex].name}`);
    });
    qualityControl.addEventListener("change", () => applyQuality(Number(qualityControl.value), true));
    syncQualityUi(config.qualityIndex);

    pauseButton.addEventListener("click", () => {
      config.paused = !config.paused;
      pauseButton.classList.toggle("is-paused", config.paused);
      pauseButton.classList.toggle("is-active", !config.paused);
      pauseButton.setAttribute("aria-pressed", String(config.paused));
      pauseButton.setAttribute("aria-label", config.paused ? "Resume simulation" : "Pause simulation");
      pausedFrameDrawn = false;
      statusLabel.textContent = config.paused ? "WEBGPU SIMULATION PAUSED" : "WEBGPU COMPUTE LIVE";
    });
    resetButton.addEventListener("click", () => {
      seedFluid(true);
      pausedFrameDrawn = false;
      resetButton.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(-360deg)" }], { duration: 520, easing: "cubic-bezier(.2,.8,.2,1)" });
    });

    document.querySelectorAll(".swatch").forEach((button) => {
      button.addEventListener("click", () => {
        config.palette = button.dataset.palette;
        document.querySelectorAll(".swatch").forEach((swatch) => {
          const selected = swatch === button;
          swatch.classList.toggle("is-selected", selected);
          swatch.setAttribute("aria-pressed", String(selected));
        });
        seedFluid(false);
        pausedFrameDrawn = false;
      });
    });

    fullscreenButton.addEventListener("click", async () => {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    });
    document.addEventListener("fullscreenchange", () => fullscreenButton.setAttribute("aria-label", document.fullscreenElement ? "Exit fullscreen" : "Enter fullscreen"));

    let audioContext;
    let audioNodes;
    soundButton.addEventListener("click", async () => {
      if (!audioContext) {
        audioContext = new AudioContext();
        const gain = audioContext.createGain();
        const filter = audioContext.createBiquadFilter();
        const oscillatorA = audioContext.createOscillator();
        const oscillatorB = audioContext.createOscillator();
        oscillatorA.type = "sine";
        oscillatorA.frequency.value = 48;
        oscillatorB.type = "triangle";
        oscillatorB.frequency.value = 73;
        filter.type = "lowpass";
        filter.frequency.value = 180;
        gain.gain.value = 0;
        oscillatorA.connect(filter);
        oscillatorB.connect(filter);
        filter.connect(gain);
        gain.connect(audioContext.destination);
        oscillatorA.start();
        oscillatorB.start();
        audioNodes = { gain };
      }
      if (audioContext.state === "suspended") await audioContext.resume();
      const enabled = soundButton.getAttribute("aria-pressed") !== "true";
      audioNodes.gain.gain.cancelScheduledValues(audioContext.currentTime);
      audioNodes.gain.gain.linearRampToValueAtTime(enabled ? 0.018 : 0, audioContext.currentTime + 0.28);
      soundButton.setAttribute("aria-pressed", String(enabled));
      soundButton.classList.toggle("is-on", enabled);
    });

    document.addEventListener("keydown", (event) => {
      if (event.code === "Space") { event.preventDefault(); pauseButton.click(); }
      if (event.key.toLowerCase() === "r") resetButton.click();
    });

    const adapterInfo = adapter.info || {};
    gpuValue.textContent = (adapterInfo.device || adapterInfo.description || adapterInfo.vendor || "WEBGPU").toString().slice(0, 18).toUpperCase();
    particleValue.textContent = config.particleCount.toLocaleString();
    pressureValue.textContent = config.pressureIterations;
    gpuError.hidden = true;
    statusLabel.textContent = "WEBGPU COMPUTE LIVE";
    document.documentElement.dataset.gpuBackend = "webgpu";
    requestAnimationFrame(frame);
  }
})();
