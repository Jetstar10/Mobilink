import { useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { Html, OrbitControls } from '@react-three/drei'
import type { BusLayout, BusSeat } from '../lib/types'

const STATE_COLOUR: Record<string, string> = { AVAILABLE: '#5fb784', OCCUPIED: '#7b8494', UNKNOWN: '#f5dda7' }
const PRIORITY_X = [3.0, 2.2]
const BAY_X = [0.1, -1.3]

function seatPosition(seat: BusSeat, index: number): [number, number, number] {
  if (seat.kind === 'priority') return [PRIORITY_X[index % 2], 0, index < 2 ? -0.8 : 0.8]
  const row = seat.row || 1
  const z = { A: -0.95, B: -0.5, C: 0.5, D: 0.95 }[seat.column || 'A'] || 0
  return [-2.6 - (row - 1) * 0.8, 0, z]
}

function Seat({ seat, index, selected, onSelect }: { seat: BusSeat; index: number; selected: boolean; onSelect: (seat: BusSeat) => void }) {
  const [x, , z] = seatPosition(seat, index)
  const colour = STATE_COLOUR[seat.state] || STATE_COLOUR.UNKNOWN
  const priority = seat.kind === 'priority'
  return (
    <group position={[x, 0, z]} onClick={event => { event.stopPropagation(); onSelect(seat) }} scale={selected ? 1.15 : 1}>
      <mesh position-y={0.72} castShadow><boxGeometry args={[0.46, 0.14, priority ? 0.5 : 0.4]} /><meshStandardMaterial color={colour} roughness={0.8} /></mesh>
      <mesh position={[-0.22, 1.02, 0]} castShadow><boxGeometry args={[0.08, 0.56, priority ? 0.5 : 0.4]} /><meshStandardMaterial color={colour} roughness={0.8} /></mesh>
      <mesh position-y={0.45}><cylinderGeometry args={[0.04, 0.04, 0.5, 8]} /><meshStandardMaterial color="#9aa5a0" /></mesh>
      {priority && <mesh position={[-0.22, 1.34, 0]}><boxGeometry args={[0.1, 0.1, 0.5]} /><meshStandardMaterial color="#e0a43a" emissive="#e0a43a" emissiveIntensity={0.25} /></mesh>}
      {seat.state === 'OCCUPIED' && <mesh position={[0, 1.15, 0]}><capsuleGeometry args={[0.15, 0.35, 4, 8]} /><meshStandardMaterial color="#5b6472" roughness={0.9} /></mesh>}
      {selected && <mesh position-y={0.66} rotation-x={-Math.PI / 2}><ringGeometry args={[0.36, 0.44, 24]} /><meshBasicMaterial color="#164e3b" /></mesh>}
    </group>
  )
}

export default function BusCutaway3D({ layout, service, reducedMotion, onSelect, selectedId }: {
  layout: BusLayout; service: string; reducedMotion: boolean; selectedId: string | null; onSelect: (seat: BusSeat | null) => void
}) {
  const [hovered, setHovered] = useState(false)
  const rampFault = layout.ramp.state !== 'OPERATIONAL'
  return (
    <div className={hovered ? 'bus-cutaway hovering' : 'bus-cutaway'}>
      <Canvas shadows dpr={[1, 2]} camera={{ position: [7, 8, 9], fov: 40 }} onPointerMissed={() => onSelect(null)}
        aria-label={`3D cutaway of simulated bus ${service} showing seats, wheelchair bays, doors and ramp`} role="img"
        onPointerOver={() => setHovered(true)} onPointerOut={() => setHovered(false)}>
        <color attach="background" args={['#eef3ea']} />
        <hemisphereLight args={['#fffdf5', '#cfe0d2', 1.2]} />
        <directionalLight position={[6, 12, 5]} intensity={1.4} castShadow />
        <mesh rotation-x={-Math.PI / 2} position-y={-0.01} receiveShadow><planeGeometry args={[30, 20]} /><meshStandardMaterial color="#f4f1e6" /></mesh>
        {/* chassis + floor */}
        <mesh position={[0, 0.25, 0]} castShadow receiveShadow><boxGeometry args={[12.2, 0.3, 2.6]} /><meshStandardMaterial color="#164e3b" roughness={0.7} /></mesh>
        <mesh position={[0, 0.42, 0]} receiveShadow><boxGeometry args={[12, 0.05, 2.45]} /><meshStandardMaterial color="#fffaf0" roughness={0.9} /></mesh>
        {[-4.2, 4.0].map(x => [-1.3, 1.3].map(z => <mesh key={`${x}${z}`} position={[x, 0.45, z]} rotation-x={Math.PI / 2}><cylinderGeometry args={[0.5, 0.5, 0.3, 20]} /><meshStandardMaterial color="#2b2f33" /></mesh>))}
        {/* right wall (cutaway, translucent) */}
        <mesh position={[0, 0.95, 1.25]}><boxGeometry args={[12, 1.0, 0.06]} /><meshStandardMaterial color="#e2f1e7" transparent opacity={0.55} /></mesh>
        {/* left (kerb-side) wall with door openings */}
        <mesh position={[-3.4, 0.95, -1.25]}><boxGeometry args={[5.2, 1.0, 0.06]} /><meshStandardMaterial color="#e2f1e7" transparent opacity={0.55} /></mesh>
        <mesh position={[2.25, 0.95, -1.25]}><boxGeometry args={[3.0, 1.0, 0.06]} /><meshStandardMaterial color="#e2f1e7" transparent opacity={0.55} /></mesh>
        <mesh position={[5.5, 0.95, -1.25]}><boxGeometry args={[1.0, 1.0, 0.06]} /><meshStandardMaterial color="#e2f1e7" transparent opacity={0.55} /></mesh>
        <mesh position={[6.05, 1.2, 0]}><boxGeometry args={[0.08, 1.5, 2.5]} /><meshStandardMaterial color="#bfe3f0" transparent opacity={0.45} /></mesh>
        <mesh position={[-6.0, 0.95, 0]}><boxGeometry args={[0.08, 1.0, 2.5]} /><meshStandardMaterial color="#e2f1e7" transparent opacity={0.6} /></mesh>
        {/* driver */}
        <mesh position={[5.3, 0.8, 0.6]}><boxGeometry args={[0.6, 0.5, 0.6]} /><meshStandardMaterial color="#c9d2cc" /></mesh>
        {/* doors */}
        {layout.doors.map(door => {
          const x = door.position === 'front' ? 4.3 : 0.1
          return <group key={door.id} position={[x, 0, -1.25]}>
            {[-0.5, 0.5].map(offset => <mesh key={offset} position={[offset, 1.1, 0]}><boxGeometry args={[0.08, 1.4, 0.08]} /><meshStandardMaterial color="#164e3b" /></mesh>)}
            <mesh position={[0, 0.46, 0.3]} rotation-x={-Math.PI / 2}><planeGeometry args={[1, 0.5]} /><meshStandardMaterial color="#f5dda7" /></mesh>
            <Html position={[0, 2.2, 0]} center className="bus-scene-label">{door.position === 'front' ? 'Entrance' : 'Exit · ramp'}</Html>
          </group>
        })}
        {/* ramp at middle door */}
        <mesh position={[0.1, 0.22, -1.9]} rotation-x={-0.3}><boxGeometry args={[1.0, 0.05, 1.3]} /><meshStandardMaterial color={rampFault ? '#d9534f' : '#9cc9a8'} /></mesh>
        {rampFault && <Html position={[0.1, 1.0, -2.4]} center className="bus-scene-label warning">Ramp fault</Html>}
        {/* wheelchair bays */}
        {layout.wheelchairBays.map((bay, index) => <group key={bay.id} position={[BAY_X[index] ?? -1.3, 0, 0.62]} onClick={event => { event.stopPropagation(); onSelect(bay) }}>
          <mesh position-y={0.46} rotation-x={-Math.PI / 2}><planeGeometry args={[1.2, 1.0]} /><meshStandardMaterial color={bay.state === 'OCCUPIED' ? '#7b8494' : bay.state === 'UNKNOWN' ? '#f5dda7' : '#7fb3e0'} /></mesh>
          {bay.state === 'OCCUPIED' && <mesh position-y={0.85}><boxGeometry args={[0.7, 0.7, 0.6]} /><meshStandardMaterial color="#5b6472" /></mesh>}
          {selectedId === bay.id && <mesh position-y={0.47} rotation-x={-Math.PI / 2}><ringGeometry args={[0.6, 0.7, 32]} /><meshBasicMaterial color="#164e3b" /></mesh>}
          <Html position={[0, 1.6, 0]} center className="bus-scene-label">♿ {bay.id}</Html>
        </group>)}
        {layout.prioritySeats.map((seat, index) => <Seat key={seat.id} seat={seat} index={index} selected={selectedId === seat.id} onSelect={onSelect} />)}
        {layout.regularSeats.map((seat, index) => <Seat key={seat.id} seat={seat} index={index} selected={selectedId === seat.id} onSelect={onSelect} />)}
        <Html position={[2.6, 2.1, 0]} center className="bus-scene-label priority">Priority seats</Html>
        <OrbitControls makeDefault enableDamping={!reducedMotion} autoRotate={false} minDistance={6} maxDistance={22} maxPolarAngle={Math.PI / 2.2} target={[0, 0.6, 0]} />
      </Canvas>
    </div>
  )
}
