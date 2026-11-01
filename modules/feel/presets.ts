// Starting points for the Feel tab. Built-in textures only, so they play before any art exists.
import type { Sequence } from './runtime';

const GOLD = ['#ffd84d', '#ffb31a', '#fff2a8'];
const HOT = ['#ffffff', '#ffd27a', '#ff8a3d'];

export const PRESETS: { id: string; label: string; seq: Sequence }[] = [
  { id: 'coin', label: 'Coin pickup', seq: { moment: 'coin pickup', layers: [
    { type: 'squash', scale: [1.15, 0.88], ms: 200 },
    { type: 'flash', area: 'circle', color: '#ffe680', alpha: 0.5, radius: 70, ms: 120, blend: 'add' },
    { type: 'ring', color: '#ffd84d', radius: [6, 46], width: 4, ms: 260 },
    { type: 'particles', texture: 'builtin:star', count: 8, color: GOLD, speed: [120, 240], angle: [200, 340], size: [8, 14], gravity: 420, life: [380, 560], spin: [-6, 6], blend: 'add' },
    { t: 30, type: 'popup', text: '+{amount}', color: '#ffe066', size: 24, rise: 40 },
  ] } },
  { id: 'hit', label: 'Hit', seq: { moment: 'hit', layers: [
    { type: 'hitstop', ms: 45 },
    { type: 'squash', scale: [0.82, 1.18], ms: 240 },
    { type: 'flash', area: 'circle', color: '#ffffff', alpha: 0.7, radius: 90, ms: 80, blend: 'add' },
    { type: 'shake', amp: 4, ms: 150 },
    { type: 'particles', texture: 'builtin:spark', count: 10, color: HOT, speed: [260, 520], size: [16, 26], life: [160, 300], drag: 6, blend: 'add' },
    { t: 20, type: 'popup', text: '{dmg}', color: '#ffffff', size: 26, rise: 36, jitter: [0, 18] },
  ] } },
  { id: 'crit', label: 'Critical hit', seq: { moment: 'critical hit', layers: [
    { type: 'hitstop', ms: 90 },
    { type: 'flash', color: '#ffffff', alpha: 0.35, ms: 70 },
    { type: 'zoom', amount: 0.05, ms: 260, ease: 'outBack' },
    { type: 'shake', amp: 10, ms: 260 },
    { type: 'squash', scale: [0.7, 1.3], ms: 320 },
    { type: 'ring', color: '#fff3c4', radius: [10, 120], width: 8, ms: 280, blend: 'add' },
    { type: 'particles', texture: 'builtin:spark', count: 18, color: HOT, speed: [380, 760], size: [20, 34], life: [200, 380], drag: 5, blend: 'add' },
    { type: 'particles', texture: 'builtin:shard', count: 8, color: ['#ffffff', '#ffe08a'], speed: [200, 420], size: [10, 16], gravity: 900, life: [400, 650], spin: [-10, 10] },
    { t: 60, type: 'popup', text: 'CRIT {dmg}', color: '#ffd23d', size: 34, pop: 1.7, rise: 52 },
    { type: 'haptic', pattern: 'heavy' },
  ] } },
  { id: 'hurt', label: 'Damage taken', seq: { moment: 'player takes damage', layers: [
    { type: 'flash', color: '#ff2a2a', alpha: 0.32, ms: 220 },
    { type: 'shake', amp: 8, ms: 240, falloff: 'linear' },
    { type: 'squash', scale: [1.2, 0.85], ms: 260 },
    { type: 'particles', texture: 'builtin:dot', count: 10, color: ['#ff4d4d', '#b81d1d'], speed: [140, 300], angle: [200, 340], size: [5, 9], gravity: 900, life: [400, 700] },
    { type: 'haptic', pattern: 'medium' },
  ] } },
  { id: 'levelup', label: 'Level up', seq: { moment: 'level up', layers: [
    { type: 'zoom', amount: 0.03, ms: 500, ease: 'outBack' },
    { type: 'flash', area: 'circle', color: '#8fe3ff', alpha: 0.6, radius: 200, ms: 320, blend: 'add' },
    { type: 'ring', color: '#9fe8ff', radius: [10, 160], width: 6, ms: 500, blend: 'add' },
    { t: 120, type: 'ring', color: '#ffffff', radius: [10, 110], width: 4, ms: 420, blend: 'add' },
    { type: 'particles', texture: 'builtin:star', count: 24, emit: 450, color: ['#ffffff', '#9fe8ff', '#ffe680'], speed: [60, 160], angle: [240, 300], spread: [0, 40], size: [8, 16], gravity: -160, drag: 1, life: [700, 1100], spin: [-4, 4], blend: 'add' },
    { t: 100, type: 'popup', text: 'LEVEL UP!', color: '#ffffff', size: 34, pop: 1.5, rise: 30, ms: 1100 },
  ] } },
  { id: 'button', label: 'Button press', seq: { moment: 'button press', layers: [
    { type: 'squash', scale: [0.9, 0.9], ms: 180 },
    { type: 'ring', color: '#ffffff', radius: [4, 30], width: 3, ms: 200 },
    { type: 'particles', texture: 'builtin:dot', count: 6, color: '#ffffff', speed: [80, 140], size: [3, 5], life: [180, 260], drag: 6 },
  ] } },
  { id: 'reward', label: 'Big reward', seq: { moment: 'big reward / chest open', layers: [
    { type: 'flash', color: '#fff6d0', alpha: 0.5, ms: 260 },
    { type: 'zoom', amount: 0.04, ms: 600, ease: 'outBack' },
    { type: 'shake', amp: 3, ms: 300 },
    { type: 'particles', texture: 'builtin:glow', count: 1, color: '#ffd84d', speed: 0, size: 260, shrink: 1.4, life: 700, blend: 'add' },
    { type: 'particles', texture: 'builtin:star', count: 36, color: GOLD, speed: [260, 620], angle: [190, 350], size: [10, 18], gravity: 1000, drag: 1.2, life: [700, 1100], spin: [-8, 8], blend: 'add' },
    { t: 80, type: 'ring', color: '#ffd84d', radius: [20, 200], width: 6, ms: 500, blend: 'add' },
    { t: 120, type: 'popup', text: '+{amount}', color: '#ffe066', size: 40, pop: 1.6, rise: 60, ms: 1200 },
    { type: 'haptic', pattern: [20, 40, 20] },
  ] } },
  { id: 'explosion', label: 'Explosion', seq: { moment: 'explosion', layers: [
    { type: 'hitstop', ms: 60 },
    { type: 'flash', color: '#fff2c0', alpha: 0.6, ms: 120 },
    { type: 'zoom', amount: 0.06, ms: 320 },
    { type: 'shake', amp: 14, ms: 420 },
    { type: 'particles', texture: 'builtin:glow', count: 3, color: ['#ffd27a', '#ff8a3d'], speed: [0, 30], size: [140, 200], shrink: 1.6, life: [260, 380], blend: 'add' },
    { type: 'particles', texture: 'builtin:smoke', count: 14, color: ['#5a5148', '#7a6e62', '#3d3732'], speed: [60, 200], size: [40, 70], shrink: 1.8, drag: 2.5, gravity: -60, life: [700, 1200], fade: 'late', spin: [-1, 1] },
    { type: 'particles', texture: 'builtin:spark', count: 24, color: HOT, speed: [400, 900], size: [22, 38], life: [200, 420], drag: 4, blend: 'add' },
    { type: 'ring', color: '#ffe0a0', radius: [20, 220], width: 10, ms: 360, blend: 'add' },
    { type: 'haptic', pattern: 'heavy' },
  ] } },
];
