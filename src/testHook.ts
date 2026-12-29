import { pinsOf } from './catalog/index.ts'
import { findIssues } from './checks/issues.ts'
import { computeNets } from './core/nets.ts'
import { toScreen, useEditor } from './store/editor.ts'
import { legsOf } from './wiring/footprints.ts'
import { wiringNets } from './wiring/nets.ts'
import { sameCircuit } from './wiring/sync.ts'

/** Read-only access to the running editor for the browser tests. Never part of the production build. */
export const testHook = { useEditor, computeNets, pinsOf, toScreen, legsOf, wiringNets, sameCircuit, findIssues }
export type TestHook = typeof testHook
