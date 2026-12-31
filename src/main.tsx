import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/barlow/latin-400.css'
import '@fontsource/barlow/latin-500.css'
import '@fontsource/barlow/latin-600.css'
import '@fontsource/barlow-semi-condensed/latin-500.css'
import '@fontsource/barlow-semi-condensed/latin-600.css'
import './motion/tokens.css'
import './styles.css'
import './motion/chrome.css'
import './motion/panels.css'
import './motion/sheet.css'
import './motion/current.css'
import { App } from './App.tsx'
import { SafeApp } from './ui/Crash.tsx'

createRoot(document.getElementById('root')!).render(<StrictMode><SafeApp><App /></SafeApp></StrictMode>)

if (import.meta.env.DEV || import.meta.env.MODE === 'test') void import('./testHook.ts').then(({ testHook }) => Object.assign(window, { testHook }))
