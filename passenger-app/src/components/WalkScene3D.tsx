import { useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Html, OrbitControls } from '@react-three/drei'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import { boundsOf, distanceMetres, pathLength, pointAlong, toLocalMetres } from '../lib/geo'
import { loadMapContext, pointInRing, type MapContext } from '../lib/vectorTiles'
import type { JourneyLeg, LatLng } from '../lib/types'

const PALETTE = {
  ground: '#f4f1e6', park: '#cfe6d3', road: '#ffffff', path: '#fffaf0', building: '#f6efe0', buildingEstimated: '#e6e2d8',
  destination: '#f0b85a', route: '#164e3b', routeEdge: '#9cc9a8', arrow: '#e0a43a', arrowActive: '#164e3b', tree: '#8fc79f', trunk: '#b08a62',
}
const ROAD_WIDTH: Record<string, number> = { motorway: 14, trunk: 13, primary: 12, secondary: 10, tertiary: 9, minor: 7, service: 4.5, path: 2.4 }

type Props = {
  leg: JourneyLeg
  activeStep: number
  onSelectStep: (step: number) => void
  reducedMotion: boolean
  onStatus?: (status: string) => void
}

type Projector = (point: LatLng) => THREE.Vector3

function ribbon(points: THREE.Vector3[], width: number, y: number) {
  const positions: number[] = []
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    const direction = new THREE.Vector3(b.x - a.x, 0, b.z - a.z)
    if (direction.lengthSq() < 1e-6) continue
    const normal = new THREE.Vector3(-direction.z, 0, direction.x).normalize().multiplyScalar(width / 2)
    const corners = [a.clone().add(normal), a.clone().sub(normal), b.clone().add(normal), b.clone().sub(normal)]
    corners.forEach(corner => { corner.y = y })
    positions.push(...corners[0].toArray(), ...corners[1].toArray(), ...corners[2].toArray(), ...corners[1].toArray(), ...corners[3].toArray(), ...corners[2].toArray())
    // round joint
    const disc = new THREE.CircleGeometry(width / 2, 10).rotateX(-Math.PI / 2).translate(b.x, y, b.z).toNonIndexed()
    positions.push(...disc.getAttribute('position').array)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  return geometry
}

function shapeFrom(rings: LatLng[][], project: Projector) {
  const toVec2 = (ring: LatLng[]) => ring.map(point => { const v = project(point); return new THREE.Vector2(v.x, -v.z) })
  const shape = new THREE.Shape(toVec2(rings[0]))
  rings.slice(1).forEach(hole => shape.holes.push(new THREE.Path(toVec2(hole))))
  return shape
}

function seeded(seed: number) {
  let value = seed % 2147483647
  return () => { value = value * 16807 % 2147483647; return (value - 1) / 2147483646 }
}

function SceneContents({ leg, activeStep, onSelectStep, reducedMotion, context, project, playing, resetToken, extent }: Props & {
  context: MapContext | null; project: Projector; playing: boolean; resetToken: number; extent: number
}) {
  const routePoints = useMemo(() => leg.coordinates.map(point => project(point).setY(1.4)), [leg.coordinates, project])
  const length = useMemo(() => pathLength(leg.coordinates), [leg.coordinates])
  const destinationPoint = leg.toCoordinate || leg.coordinates[leg.coordinates.length - 1]

  const environment = useMemo(() => {
    if (!context) return null
    const tagged: THREE.BufferGeometry[] = []
    const estimated: THREE.BufferGeometry[] = []
    let destination: THREE.BufferGeometry | null = null
    let nearestDistance = Infinity
    context.buildings.forEach(building => {
      try {
        const height = Math.max(3, Math.min(building.height, 120)) - Math.max(0, building.minHeight)
        const geometry = new THREE.ExtrudeGeometry(shapeFrom(building.rings, project), { depth: height, bevelEnabled: true, bevelSize: 0.6, bevelThickness: 0.6, bevelSegments: 1 })
          .rotateX(-Math.PI / 2).translate(0, Math.max(0, building.minHeight), 0)
        const contains = pointInRing(destinationPoint, building.rings[0])
        const gap = contains ? 0 : Math.min(...building.rings[0].map(point => distanceMetres(point, destinationPoint)))
        if (gap < 35 && gap < nearestDistance) {
          if (destination) (building.estimated ? estimated : tagged).push(destination)
          destination = geometry
          nearestDistance = gap
        } else (building.estimated ? estimated : tagged).push(geometry)
      } catch { /* skip malformed footprint */ }
    })
    const parks = context.parks.map(rings => { try { return new THREE.ShapeGeometry(shapeFrom(rings, project)).rotateX(-Math.PI / 2).translate(0, 0.05, 0) } catch { return null } })
      .filter((item): item is THREE.ShapeGeometry => item !== null)
    const roads = context.roads.map(road => ribbon(road.points.map(project), ROAD_WIDTH[road.cls] || 4, 0.1))
    const random = seeded(Math.round(Math.abs(routePoints[0]?.x || 7) * 1000) + 11)
    const trees: THREE.Vector3[] = []
    context.parks.forEach(rings => {
      const vertices = rings[0]
      const lats = vertices.map(point => point[0]); const lngs = vertices.map(point => point[1])
      for (let attempt = 0; attempt < 40 && trees.length < 140; attempt += 1) {
        const candidate: LatLng = [Math.min(...lats) + random() * (Math.max(...lats) - Math.min(...lats)), Math.min(...lngs) + random() * (Math.max(...lngs) - Math.min(...lngs))]
        if (pointInRing(candidate, vertices) && leg.coordinates.every(point => distanceMetres(point, candidate) > 9)) {
          const position = project(candidate)
          if (Math.abs(position.x) < extent && Math.abs(position.z) < extent) trees.push(position)
        }
      }
    })
    return {
      tagged: tagged.length ? mergeGeometries(tagged) : null,
      estimated: estimated.length ? mergeGeometries(estimated) : null,
      destination: destination as THREE.BufferGeometry | null,
      parks: parks.length ? mergeGeometries(parks) : null,
      roads: roads.length ? mergeGeometries(roads) : null,
      trees,
      pois: context.pois.filter(poi => leg.coordinates.some(point => distanceMetres(point, poi.point) < 60)).slice(0, 6),
    }
  }, [context, project, destinationPoint, routePoints, leg.coordinates, extent])

  const routeGeometry = useMemo(() => {
    if (routePoints.length < 2) return null
    const path = new THREE.CurvePath<THREE.Vector3>()
    for (let index = 1; index < routePoints.length; index += 1) if (routePoints[index].distanceTo(routePoints[index - 1]) > 0.01) path.add(new THREE.LineCurve3(routePoints[index - 1], routePoints[index]))
    return new THREE.TubeGeometry(path, Math.max(32, routePoints.length * 6), 1.8, 8, false)
  }, [routePoints])
  const routeBase = useMemo(() => ribbon(routePoints, 9, 0.18), [routePoints])
  const routeEdge = useMemo(() => ribbon(routePoints, 12, 0.14), [routePoints])

  const stepMarkers = useMemo(() => leg.steps.map((step, index) => {
    const position = project(step.coordinate)
    let nearest = 0
    leg.coordinates.forEach((point, pointIndex) => { if (distanceMetres(point, step.coordinate) < distanceMetres(leg.coordinates[nearest], step.coordinate)) nearest = pointIndex })
    const ahead = routePoints[Math.min(routePoints.length - 1, nearest + 1)] || position
    const heading = Math.atan2(ahead.x - position.x, ahead.z - position.z)
    return { position, heading, index }
  }), [leg.steps, leg.coordinates, project, routePoints])

  const flowArrows = useMemo(() => {
    const arrows: { position: THREE.Vector3; heading: number }[] = []
    for (let distance = 30; distance < length - 15; distance += 45) {
      const here = project(pointAlong(leg.coordinates, distance))
      const next = project(pointAlong(leg.coordinates, distance + 4))
      arrows.push({ position: here, heading: Math.atan2(next.x - here.x, next.z - here.z) })
    }
    return arrows
  }, [leg.coordinates, length, project])

  // ---------------------------------------------------------------- camera rig
  const controls = useThree(state => state.controls) as unknown as OrbitControlsImpl | null
  const getThree = useThree(state => state.get)
  const size = useThree(state => state.size)
  const walker = useRef<THREE.Group>(null)
  const walked = useRef(0)
  const defaultZoom = useMemo(() => Math.max(0.4, Math.min(size.width, size.height) / (extent * 2.8)), [size.width, size.height, extent])
  const desiredTarget = useRef(new THREE.Vector3())
  const desiredZoom = useRef(defaultZoom)

  useEffect(() => {
    desiredTarget.current.set(0, 0, 0)
    desiredZoom.current = defaultZoom
    if (controls) {
      const camera = getThree().camera
      controls.target.set(0, 0, 0)
      camera.position.set(260, 260, 260)
      camera.zoom = defaultZoom
      camera.updateProjectionMatrix()
      controls.update()
    }
  }, [resetToken, controls, getThree, defaultZoom])

  useEffect(() => {
    const marker = stepMarkers[activeStep]
    if (!marker) return
    desiredTarget.current.copy(marker.position).setY(0)
    desiredZoom.current = defaultZoom * 2.2
    if (reducedMotion && controls) {
      const camera = getThree().camera
      const offset = camera.position.clone().sub(controls.target)
      controls.target.copy(desiredTarget.current)
      camera.position.copy(desiredTarget.current).add(offset)
      camera.zoom = desiredZoom.current
      camera.updateProjectionMatrix()
      controls.update()
    }
  }, [activeStep, stepMarkers, defaultZoom, reducedMotion, controls, getThree])

  useFrame((state, delta) => {
    const camera = state.camera
    if (playing && walker.current) {
      walked.current = (walked.current + delta * Math.max(25, length / 14)) % (length + 1)
      const position = project(pointAlong(leg.coordinates, walked.current))
      walker.current.position.set(position.x, 0, position.z)
      walker.current.visible = true
      if (!reducedMotion) desiredTarget.current.set(position.x, 0, position.z)
    } else if (walker.current) {
      walker.current.visible = playing
    }
    if (!controls || reducedMotion) return
    const target = controls.target
    if (target.distanceTo(desiredTarget.current) > 0.05 || Math.abs(camera.zoom - desiredZoom.current) > 0.002) {
      const offset = camera.position.clone().sub(target)
      target.lerp(desiredTarget.current, Math.min(1, delta * 3))
      camera.position.copy(target).add(offset)
      camera.zoom += (desiredZoom.current - camera.zoom) * Math.min(1, delta * 3)
      camera.updateProjectionMatrix()
      controls.update()
    }
  })

  const start = routePoints[0]
  const end = project(destinationPoint)

  return (
    <>
      <color attach="background" args={['#eef3ea']} />
      <hemisphereLight args={['#fffdf5', '#c9dccd', 1.1]} />
      <directionalLight position={[120, 220, 80]} intensity={1.6} castShadow shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-extent} shadow-camera-right={extent} shadow-camera-top={extent} shadow-camera-bottom={-extent} shadow-camera-far={900} />
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[extent * 4, extent * 4]} />
        <meshStandardMaterial color={PALETTE.ground} roughness={1} />
      </mesh>
      {environment?.parks && <mesh geometry={environment.parks} receiveShadow><meshStandardMaterial color={PALETTE.park} roughness={1} /></mesh>}
      {environment?.roads && <mesh geometry={environment.roads} receiveShadow><meshStandardMaterial color={PALETTE.road} roughness={0.95} /></mesh>}
      {environment?.tagged && <mesh geometry={environment.tagged} castShadow receiveShadow><meshStandardMaterial color={PALETTE.building} roughness={0.85} /></mesh>}
      {environment?.estimated && <mesh geometry={environment.estimated} castShadow receiveShadow><meshStandardMaterial color={PALETTE.buildingEstimated} roughness={0.9} transparent opacity={0.88} /></mesh>}
      {environment?.destination && <mesh geometry={environment.destination} castShadow><meshStandardMaterial color={PALETTE.destination} roughness={0.7} /></mesh>}
      {environment?.trees.map((tree, index) => <group key={index} position={[tree.x, 0, tree.z]} scale={0.8 + (index % 5) * 0.08}>
        <mesh position-y={2} castShadow><cylinderGeometry args={[0.5, 0.7, 4, 6]} /><meshStandardMaterial color={PALETTE.trunk} roughness={1} /></mesh>
        <mesh position-y={6.2} castShadow><icosahedronGeometry args={[3.4, 1]} /><meshStandardMaterial color={PALETTE.tree} roughness={0.9} flatShading /></mesh>
      </group>)}
      {environment?.pois.map(poi => { const position = project(poi.point); return <group key={`${poi.name}-${poi.point.join()}`} position={[position.x, 0, position.z]}>
        <mesh position-y={3}><sphereGeometry args={[1.6, 12, 12]} /><meshStandardMaterial color="#8b9bb0" /></mesh>
        <Html position={[0, 7, 0]} center className="scene-poi-label" zIndexRange={[20, 0]}>{poi.name}</Html>
      </group> })}

      <mesh geometry={routeEdge} receiveShadow><meshStandardMaterial color={PALETTE.routeEdge} roughness={1} /></mesh>
      <mesh geometry={routeBase} receiveShadow><meshStandardMaterial color={PALETTE.path} roughness={1} /></mesh>
      {routeGeometry && <mesh geometry={routeGeometry} castShadow><meshStandardMaterial color={PALETTE.route} roughness={0.55} /></mesh>}
      {flowArrows.map((arrow, index) => <mesh key={index} position={[arrow.position.x, 3.6, arrow.position.z]} rotation={[Math.PI / 2, 0, -arrow.heading]}>
        <coneGeometry args={[2.2, 4.2, 3]} /><meshStandardMaterial color="#fffdf7" roughness={0.6} />
      </mesh>)}

      {stepMarkers.map(marker => {
        const active = marker.index === activeStep
        const last = marker.index === stepMarkers.length - 1
        return <group key={marker.index} position={[marker.position.x, 0, marker.position.z]}>
          {!last && marker.index > 0 && <mesh position-y={active ? 14 : 11} rotation={[Math.PI / 2, 0, -marker.heading]} castShadow>
            <coneGeometry args={[active ? 5.5 : 4.2, active ? 11 : 8.5, 24]} />
            <meshStandardMaterial color={active ? PALETTE.arrowActive : PALETTE.arrow} roughness={0.5} />
          </mesh>}
          <mesh position-y={2.4}><cylinderGeometry args={[active ? 3.6 : 2.6, active ? 3.6 : 2.6, 1.2, 24]} /><meshStandardMaterial color={active ? PALETTE.arrowActive : '#fffdf7'} /></mesh>
          <Html position={[0, active ? 23 : 18, 0]} center zIndexRange={[40, 10]}>
            <button type="button" className={active ? 'scene-waypoint active' : 'scene-waypoint'} aria-label={`Step ${marker.index + 1}: ${leg.steps[marker.index].instruction}`}
              aria-current={active ? 'step' : undefined}
              // OrbitControls captures the pointer on the canvas wrapper; keep the press on the button so the click lands here.
              onPointerDown={event => event.stopPropagation()} onClick={() => onSelectStep(marker.index)}>{marker.index + 1}</button>
          </Html>
        </group>
      })}

      {start && <group position={[start.x, 0, start.z]}>
        <mesh position-y={5} castShadow><cylinderGeometry args={[2.6, 0.6, 10, 16]} /><meshStandardMaterial color={PALETTE.route} /></mesh>
        <mesh position-y={11}><sphereGeometry args={[3.4, 20, 20]} /><meshStandardMaterial color={PALETTE.route} /></mesh>
        <Html position={[0, 18, 0]} center className="scene-tag start" zIndexRange={[30, 0]}>Start · {leg.from}</Html>
      </group>}
      <group position={[end.x, 0, end.z]}>
        <mesh position-y={9} castShadow><cylinderGeometry args={[0.6, 0.6, 18, 10]} /><meshStandardMaterial color="#6b4f2a" /></mesh>
        <mesh position={[4.2, 15, 0]} castShadow><boxGeometry args={[8, 5, 0.6]} /><meshStandardMaterial color={PALETTE.arrow} /></mesh>
        <Html position={[0, 24, 0]} center className="scene-tag destination" zIndexRange={[30, 0]}>Destination · {leg.to}</Html>
      </group>

      <group ref={walker} visible={false}>
        <mesh position-y={3.2} castShadow><capsuleGeometry args={[1.6, 3, 6, 12]} /><meshStandardMaterial color="#fffdf7" /></mesh>
        <mesh position-y={7.4} castShadow><sphereGeometry args={[1.5, 16, 16]} /><meshStandardMaterial color={PALETTE.route} /></mesh>
      </group>
      <OrbitControls makeDefault enableDamping={!reducedMotion} maxPolarAngle={Math.PI / 2.3} minZoom={0.2} maxZoom={30} />
    </>
  )
}

export default function WalkScene3D({ leg, activeStep, onSelectStep, reducedMotion }: Props) {
  const [context, setContext] = useState<MapContext | null>(null)
  const [contextError, setContextError] = useState('')
  const [playing, setPlaying] = useState(false)
  const [resetToken, setResetToken] = useState(0)
  const bounds = useMemo(() => boundsOf(leg.coordinates, 90), [leg.coordinates])
  const centre = useMemo<LatLng>(() => [(bounds.south + bounds.north) / 2, (bounds.west + bounds.east) / 2], [bounds])
  const project = useMemo<Projector>(() => (point: LatLng) => { const { x, y } = toLocalMetres(centre, point); return new THREE.Vector3(x, 0, -y) }, [centre])
  const extent = useMemo(() => {
    const corner = toLocalMetres(centre, [bounds.north, bounds.east])
    return Math.max(120, Math.abs(corner.x), Math.abs(corner.y))
  }, [bounds, centre])

  useEffect(() => {
    let cancelled = false
    loadMapContext(bounds)
      .then(result => { if (!cancelled) { setContext(result); setContextError('') } })
      .catch(error => { if (!cancelled) setContextError(error instanceof Error ? error.message : 'Map details are unavailable.') })
    return () => { cancelled = true }
  }, [bounds])

  const estimatedCount = context?.buildings.filter(building => building.estimated).length ?? 0
  return (
    <div className="walk-scene">
      <div className="walk-scene-toolbar" role="group" aria-label="3D guide controls">
        <button type="button" onClick={() => setResetToken(value => value + 1)}>Reset camera</button>
        <button type="button" aria-pressed={playing} onClick={() => setPlaying(value => !value)}>{playing ? '❚❚ Pause walk-through' : '▶ Play walk-through'}</button>
        <button type="button" onClick={() => onSelectStep(Math.max(0, activeStep - 1))} disabled={activeStep === 0}>‹ Previous step</button>
        <button type="button" onClick={() => onSelectStep(Math.min(leg.steps.length - 1, activeStep + 1))} disabled={activeStep >= leg.steps.length - 1}>Next step ›</button>
      </div>
      <div className="walk-scene-canvas">
        <Canvas orthographic shadows dpr={[1, 2]} camera={{ position: [260, 260, 260], zoom: 1, near: -2000, far: 4000 }}
          aria-label={`Interactive 3D walking guide from ${leg.from} to ${leg.to}. Use the step buttons to move between instructions.`} role="img">
          <SceneContents leg={leg} activeStep={activeStep} onSelectStep={onSelectStep} reducedMotion={reducedMotion} context={context}
            project={project} playing={playing} resetToken={resetToken} extent={extent} />
        </Canvas>
        {!context && !contextError && <p className="walk-scene-status" role="status">Loading mapped buildings and paths…</p>}
      </div>
      <div className="walk-scene-legend">
        <span><i className="legend-route" />Your walking route (OpenStreetMap foot routing)</span>
        <span><i className="legend-building" />Buildings with mapped height</span>
        <span><i className="legend-building-est" />Height estimated ({estimatedCount} without height data)</span>
        <span><i className="legend-destination" />Destination building</span>
        <span><i className="legend-park" />Mapped parks and grass · trees are illustrative</span>
      </div>
      {contextError && <p className="walk-scene-warning" role="status">Building and park data could not be loaded ({contextError}). The route itself is still accurate.</p>}
      <p className="walk-scene-note">Buildings, parks and paths come from OpenStreetMap via OpenFreeMap. Ramps, kerbs, crossings, benches and lifts are not shown because they are not verified. This guide is illustrative — check conditions on the ground.</p>
    </div>
  )
}
