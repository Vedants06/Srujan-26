import { Component, type ReactNode } from 'react'

/** Only the 3D surface is allowed to fail; navigation and operations stay usable. */
export class SceneBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

export function webglAvailable() {
  if (new URLSearchParams(location.search).has('no3d')) return false
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2')
    if (!gl) return false
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return true
  } catch { return false }
}

export const lowGpu = new URLSearchParams(location.search).get('lowgpu') === 'true'
