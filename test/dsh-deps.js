import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function candidateAnchors() {
  const anchors = []
  if (process.env.DSH_INSTALL_DIR) {
    anchors.push(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
  }
  anchors.push(path.join(__dirname, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  anchors.push(path.join(__dirname, '..', 'package.json'))
  return anchors
}

export function resolveDshDependency(specifier) {
  for (const anchor of candidateAnchors()) {
    try {
      const req = createRequire(anchor)
      return req.resolve(specifier)
    } catch {
      // Try the next anchor.
    }
  }
  throw new Error(
    `Unable to resolve "${specifier}". Set DSH_INSTALL_DIR to the installed @deepseek-ai/dsh package or install the dependency locally.`,
  )
}

export async function importDshDependency(specifier) {
  return import(pathToFileURL(resolveDshDependency(specifier)).href)
}
