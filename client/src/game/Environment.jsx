import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import {
  AdditiveBlending,
  BackSide,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PlaneGeometry,
  Points,
  PointsMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
} from 'three'

import { DUEL_MAPS, FFA_SEA, FFA_SIZE, FFA_SKY } from '@shared/maps'
import { mulberry32 } from '@shared/rng'

import { useGame } from '../store/game'
import { useQuality } from '../store/quality'
import { itemMaterial, blockItemMaterial } from './art/items'
import { makeCrackTexture, makeLiquidTexture } from './art/atlas'
import { day, updateDay } from './dayNight'
import { runtime } from './runtime'
import { SUN } from './sun'
import { worldState } from './world'

/**
 * The sky (a gradient dome that follows the camera, with the sun), drifting block clouds,
 * the lobby's water far below, floating pollen, and the outline + cracks on the block
 * you're aiming at.
 */

/** Sky colours per world: zenith, the band above the horizon, the horizon (also the fog). */
const SKIES = {
  lobby: ['#2f72ea', '#6fa3f2', '#bcd5f6'],
  spirelands: FFA_SKY,
  ...Object.fromEntries(Object.entries(DUEL_MAPS).map(([id, m]) => [id, m.sky])),
}
/** Where the sun sits (unit vector): the same sun the terrain's shadows are baked from. */
const SUN_DIR = SUN
const zenith = new Color()
const mid = new Color()
const horizon = new Color()
const sunCol = new Color('#fff3c4')
const tmpCol = new Color()

/**
 * Draws a sky material on the far plane, whatever its real distance: the dome (400 out),
 * the sun, the stars and the clouds sit far beyond the camera's far plane on LOW (72) and
 * MEDIUM (170) and were clipped away - no clouds, no sun, a flat sky on LOW, and a big
 * circle cut out of the dome on HIGH. Pinned to the far plane they're never clipped, and
 * since they're drawn first without writing depth, the world still covers them.
 */
function atFarPlane(material, chunk = '#include <project_vertex>') {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(chunk, `${chunk}\n  gl_Position.z = gl_Position.w * 0.99999;`)
  }
  return material
}

function skyDome() {
  const geo = new SphereGeometry(400, 32, 16)
  geo.setAttribute('color', new Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3))
  return geo
}

/** Paints the dome: three-stop gradient, brighter towards the sun (`sunDir`, a unit vector). */
function paintSky(geo, colors, sunDir = SUN_DIR, glowK = 0.55) {
  zenith.set(colors[0])
  mid.set(colors[1])
  horizon.set(colors[2])
  const pos = geo.attributes.position
  const col = geo.attributes.color
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i) / 400
    const y = pos.getY(i) / 400
    const z = pos.getZ(i) / 400
    const h = Math.max(0, y)
    if (h < 0.25) tmpCol.copy(horizon).lerp(mid, h / 0.25)
    else tmpCol.copy(mid).lerp(zenith, Math.min(1, (h - 0.25) / 0.6))
    if (y < 0) tmpCol.copy(horizon)
    const toSun = Math.max(0, x * sunDir[0] + y * sunDir[1] + z * sunDir[2])
    tmpCol.lerp(sunCol, toSun ** 6 * glowK)
    col.setXYZ(i, tmpCol.r, tmpCol.g, tmpCol.b)
  }
  col.needsUpdate = true
}

/** A soft round glow (the sun), drawn once into a small canvas. */
function glowTexture() {
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 128
  const ctx = c.getContext('2d')
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  g.addColorStop(0, 'rgba(255,255,245,1)')
  g.addColorStop(0.12, 'rgba(255,250,220,1)')
  g.addColorStop(0.2, 'rgba(255,236,170,0.55)')
  g.addColorStop(0.5, 'rgba(255,220,150,0.12)')
  g.addColorStop(1, 'rgba(255,220,150,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 128, 128)
  const tex = new CanvasTexture(c)
  tex.colorSpace = SRGBColorSpace
  return tex
}

/** A unit box shaded like a cloud: white top, soft grey underside. */
function cloudGeometry() {
  const geo = new BoxGeometry(1, 1, 1)
  const shade = [
    [0.94, 0.95, 0.97],
    [0.94, 0.95, 0.97],
    [1, 1, 1],
    [0.8, 0.83, 0.88],
    [0.96, 0.97, 0.98],
    [0.9, 0.91, 0.94],
  ]
  const colors = []
  for (let f = 0; f < 6; f += 1) for (let v = 0; v < 4; v += 1) colors.push(...shade[f])
  geo.setAttribute('color', new Float32BufferAttribute(colors, 3))
  return geo
}

const MAX_CLOUDS = 64
let skyClock = 1
let wasActive = false

export function Sky() {
  const zone = useGame((s) => s.zone)
  const map = useGame((s) => (s.phase.kind === 'lobby' || s.phase.phase === 'vote' ? 'lobby' : s.phase.map))
  const clouds = useQuality((s) => s.settings.cloudCount)
  const scene = useThree((s) => s.scene)
  const { dome, sun, cloudMesh, stars, group } = useMemo(() => {
    const g = new Group()
    const d = new Mesh(skyDome(), atFarPlane(new MeshBasicMaterial({ vertexColors: true, side: BackSide, fog: false, depthWrite: false })))
    d.renderOrder = -10
    d.frustumCulled = false
    const sn = new Sprite(atFarPlane(new SpriteMaterial({ map: glowTexture(), blending: AdditiveBlending, depthWrite: false, fog: false, transparent: true }), '#include <logdepthbuf_vertex>'))
    sn.renderOrder = -9
    sn.frustumCulled = false
    sn.scale.set(150, 150, 1)
    // Clouds: solid white (no blending to pay for on a weak GPU), one draw for all of them.
    const c = new InstancedMesh(cloudGeometry(), atFarPlane(new MeshBasicMaterial({ vertexColors: true, depthWrite: false, fog: false })), MAX_CLOUDS)
    c.frustumCulled = false
    c.renderOrder = -8
    // Stars for Spirelands' nights: one draw, faded in as it gets dark.
    const starPos = []
    const rng = mulberry32(11)
    for (let i = 0; i < 420; i += 1) {
      const a = rng() * Math.PI * 2
      const h = 0.12 + rng() * 0.88
      const r = Math.sqrt(1 - h * h)
      starPos.push(Math.cos(a) * r * 380, h * 380, Math.sin(a) * r * 380)
    }
    const starGeo = new BufferGeometry()
    starGeo.setAttribute('position', new Float32BufferAttribute(starPos, 3))
    const st = new Points(starGeo, atFarPlane(new PointsMaterial({ color: '#ffffff', size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false })))
    st.renderOrder = -9
    st.frustumCulled = false
    st.visible = false
    g.add(d, st, sn, c)
    return { dome: d, sun: sn, cloudMesh: c, stars: st, group: g }
  }, [])

  // Colours per map; the fog takes the horizon colour so far islands melt into the sky.
  useEffect(() => {
    const colors = SKIES[zone === 'lobby' ? 'lobby' : map] || SKIES.lobby
    paintSky(dome.geometry, colors)
    if (scene.fog) scene.fog.color.set(colors[2])
    scene.background = new Color(colors[2])
  }, [zone, map, dome, scene])

  // Big flat blocky clouds on one layer high overhead, each a main slab with one or two
  // more beside it (a lumpy outline, not a box), and a few low banks far out at sea.
  useEffect(() => {
    const rng = mulberry32(7)
    const o = new Object3D()
    const CENTER = 128
    let i = 0
    while (i < MAX_CLOUDS) {
      const a = rng() * Math.PI * 2
      const low = i % 9 === 8
      const r = low ? 180 + rng() * 80 : 20 + rng() * 240
      const cx = CENTER + Math.cos(a) * r
      const cz = CENTER + Math.sin(a) * r
      const y = low ? 40 + rng() * 8 : 98 + Math.floor(rng() * 3) * 0.5
      const w = 14 + rng() * 22
      const d = 10 + rng() * 16
      const parts = low ? 1 : 1 + Math.floor(rng() * 3)
      for (let k = 0; k < parts && i < MAX_CLOUDS; k += 1, i += 1) {
        const ox = k === 0 ? 0 : (rng() - 0.5) * w
        const oz = k === 0 ? 0 : (rng() < 0.5 ? -1 : 1) * d * (0.45 + rng() * 0.2)
        o.position.set(cx + ox, y, cz + oz)
        o.scale.set(k === 0 ? w : w * (0.4 + rng() * 0.4), low ? 5 : 3, k === 0 ? d : d * (0.5 + rng() * 0.3))
        o.updateMatrix()
        cloudMesh.setMatrixAt(i, o.matrix)
      }
    }
    cloudMesh.count = Math.min(MAX_CLOUDS, clouds)
    cloudMesh.instanceMatrix.needsUpdate = true
  }, [cloudMesh, clouds])

  useFrame(({ camera }, dt) => {
    dome.position.copy(camera.position)
    stars.position.copy(camera.position)
    cloudMesh.position.x = ((cloudMesh.position.x + dt * 0.8 + 120) % 240) - 120
    // Spirelands' day and night (elsewhere: always day).
    const active = worldState.arena === 'ffa' && worldState.kind === 'match'
    updateDay(active)
    const o = active ? day.orb : null
    const dir = o ? [o.x, o.y, o.z] : SUN_DIR
    sun.position.set(camera.position.x + dir[0] * 360, camera.position.y + dir[1] * 360, camera.position.z + dir[2] * 360)
    // The moon: smaller and pale blue; the sun warm.
    sun.material.color.set(day.moon ? '#cfe0ff' : '#ffffff')
    sun.scale.setScalar(day.moon ? 70 : 150)
    stars.visible = active && day.night > 0.05
    stars.material.opacity = Math.min(1, day.night * 1.2)
    const shade = day.light
    cloudMesh.material.color.copy(day.tint).multiplyScalar(shade)
    // Figures and held items are unlit: they dim with the sky.
    const lit = active ? day.light : 1
    itemMaterial.color.copy(day.tint).multiplyScalar(lit)
    blockItemMaterial.color.copy(day.tint).multiplyScalar(lit)
    // Repaint the dome (and fog) a few times a second while the day turns.
    skyClock += dt
    if (active && skyClock > 0.5) {
      skyClock = 0
      paintSky(dome.geometry, day.sky, dir, day.moon ? 0.12 : 0.55)
      if (scene.fog) scene.fog.color.copy(day.sky[2])
      if (scene.background?.isColor) scene.background.copy(day.sky[2])
      wasActive = true
    } else if (!active && wasActive) {
      wasActive = false
      const colors = SKIES[zone === 'lobby' ? 'lobby' : map] || SKIES.lobby
      paintSky(dome.geometry, colors)
      if (scene.fog) scene.fog.color.set(colors[2])
      // Reuse the background colour (no new objects inside the frame loop).
      if (scene.background?.isColor) scene.background.set(colors[2])
    }
  })

  useEffect(
    () => () => {
      dome.geometry.dispose()
      dome.material.dispose()
      sun.material.map.dispose()
      sun.material.dispose()
      cloudMesh.geometry.dispose()
      cloudMesh.material.dispose()
      stars.geometry.dispose()
      stars.material.dispose()
    },
    [dome, sun, cloudMesh, stars],
  )

  return <primitive object={group} />
}

/**
 * The open water: far under the lobby island, and Spirelands' sea running on past the
 * world's edge to the horizon (inside the world the sea's own blocks cover it). A base
 * layer plus, from MEDIUM up, a brighter glint layer drifting the other way. Duel arenas
 * float over the open sky: no water there.
 */
export function Liquid() {
  const shimmer = useQuality((s) => s.settings.particles)
  const { water, waterGlint } = useMemo(() => {
    const geo = new PlaneGeometry(900, 900)
    geo.rotateX(-Math.PI / 2)
    const tex = (kind, repeat) => {
      const t = makeLiquidTexture(kind)
      t.repeat.set(repeat, repeat)
      return t
    }
    // Seen from under the waves too (swimming): both sides.
    const w = new Mesh(geo, new MeshBasicMaterial({ map: tex('water', 200), side: DoubleSide }))
    const wg = new Mesh(geo, new MeshBasicMaterial({ map: tex('waterGlint', 140), transparent: true, blending: AdditiveBlending, depthWrite: false, opacity: 0.55 }))
    w.position.set(64, 2, 64)
    wg.position.set(64, 2.05, 64)
    return { water: w, waterGlint: wg }
  }, [])

  useFrame((_, dt) => {
    const inLobby = worldState.kind === 'lobby'
    const atSea = worldState.arena === 'ffa'
    const shown = inLobby || atSea
    water.visible = shown
    waterGlint.visible = shown && shimmer
    if (!shown) return
    // Just under the sea blocks' tops, so inside the world they hide it.
    const y = atSea ? FFA_SEA + 0.9 : 2
    const c = atSea ? FFA_SIZE.x / 2 : 64
    if (water.position.y !== y) {
      water.position.set(c, y, c)
      waterGlint.position.set(c, y + 0.05, c)
    }
    const scroll = (mesh, sx, sz) => {
      const o = mesh.material.map.offset
      o.x = (o.x + dt * sx) % 1
      o.y = (o.y + dt * sz) % 1
    }
    water.material.color.copy(day.tint).multiplyScalar(atSea && day.active ? day.light : 1)
    scroll(water, 0.01, 0.004)
    if (waterGlint.visible) scroll(waterGlint, -0.008, 0.011)
  })

  useEffect(
    () => () => {
      water.geometry.dispose()
      for (const m of [water, waterGlint]) {
        m.material.map.dispose()
        m.material.dispose()
      }
    },
    [water, waterGlint],
  )

  return (
    <>
      <primitive object={water} />
      <primitive object={waterGlint} />
    </>
  )
}

const MAX_MOTES = 80
const _mote = new Object3D()

/**
 * Floating motes around you: drifting pollen, warmer in a fight. MEDIUM and HIGH only
 * (one instanced mesh, positions from a fixed pool).
 */
export function Motes() {
  const enabled = useQuality((s) => s.settings.particles)
  const { mesh, motes } = useMemo(() => {
    const m = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ color: '#ffffff', transparent: true, blending: AdditiveBlending, depthWrite: false }), MAX_MOTES)
    m.frustumCulled = false
    const rng = mulberry32(11)
    const list = Array.from({ length: MAX_MOTES }, () => ({ ox: rng() * 60 - 30, oz: rng() * 60 - 30, h: rng(), speed: 0.3 + rng() * 0.7, phase: rng() * 6.3, size: 0.05 + rng() * 0.07 }))
    return { mesh: m, motes: list }
  }, [])

  useEffect(
    () => () => {
      mesh.geometry.dispose()
      mesh.material.dispose()
    },
    [mesh],
  )

  useFrame(({ camera }) => {
    mesh.visible = enabled
    if (!enabled) return
    const t = performance.now() / 1000
    const inMatch = worldState.kind === 'match'
    mesh.material.color.set(inMatch ? '#ffe2a8' : '#fff6c8')
    const cx = camera.position.x
    const cz = camera.position.z
    const base = camera.position.y - 6
    const span = 14
    for (let i = 0; i < MAX_MOTES; i += 1) {
      const m = motes[i]
      // Each rises through its band and wraps; the field repeats around the camera.
      const h = (m.h + t * m.speed * 0.015) % 1
      const x = cx + ((((m.ox + Math.sin(t * 0.4 + m.phase) * 2 - cx) % 60) + 90) % 60) - 30
      const z = cz + ((((m.oz + Math.cos(t * 0.3 + m.phase) * 2 - cz) % 60) + 90) % 60) - 30
      _mote.position.set(x, base + h * span, z)
      _mote.rotation.set(t + m.phase, t * 0.7, 0)
      _mote.scale.setScalar(m.size * Math.sin(h * Math.PI))
      _mote.updateMatrix()
      mesh.setMatrixAt(i, _mote.matrix)
    }
    mesh.instanceMatrix.needsUpdate = true
  })

  return <primitive object={mesh} />
}

/**
 * Black outline on the block you're aiming at, its cracks while you break it, and a
 * glowing see-through box where a held block would go (Player.findPlacement).
 */
export function BlockOutline() {
  const { outline, crack, ghost } = useMemo(() => {
    const box = new BoxGeometry(1.004, 1.004, 1.004)
    const o = new LineSegments(new EdgesGeometry(box), new LineBasicMaterial({ color: '#111111', transparent: true, opacity: 0.7 }))
    o.visible = false
    const tex = makeCrackTexture()
    tex.repeat.set(1, 0.2)
    const c = new Mesh(
      new BoxGeometry(1.006, 1.006, 1.006),
      new MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
    )
    c.visible = false
    const gBox = new BoxGeometry(1.002, 1.002, 1.002)
    const g = new Mesh(gBox, new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.22, depthWrite: false }))
    const gEdges = new LineSegments(new EdgesGeometry(gBox), new LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95 }))
    g.add(gEdges)
    g.visible = false
    return { outline: o, crack: c, ghost: g }
  }, [])

  useFrame(() => {
    const t = runtime.target
    const show = t.kind === 'block' && runtime.zone === 'match'
    outline.visible = show
    const pl = runtime.place
    ghost.visible = pl.ok && runtime.zone === 'match'
    if (ghost.visible) {
      ghost.position.set(pl.x + 0.5, pl.y + 0.5, pl.z + 0.5)
      ghost.material.opacity = 0.16 + Math.sin(performance.now() / 160) * 0.08
    }
    if (show) outline.position.set(t.x + 0.5, t.y + 0.5, t.z + 0.5)
    const d = runtime.dig
    const digging = show && d.progress > 0.02 && d.x === t.x && d.y === t.y && d.z === t.z
    crack.visible = digging
    if (digging) {
      crack.position.set(d.x + 0.5, d.y + 0.5, d.z + 0.5)
      const stage = Math.min(4, Math.floor(d.progress * 5))
      crack.material.map.offset.y = stage * 0.2
    }
  })

  useEffect(
    () => () => {
      outline.geometry.dispose()
      outline.material.dispose()
      crack.geometry.dispose()
      crack.material.map.dispose()
      crack.material.dispose()
      ghost.geometry.dispose()
      ghost.material.dispose()
      ghost.children[0].geometry.dispose()
      ghost.children[0].material.dispose()
    },
    [outline, crack, ghost],
  )

  return (
    <>
      <primitive object={outline} />
      <primitive object={crack} />
      <primitive object={ghost} />
    </>
  )
}
