/** Provided by the `diagram-files` plugin in vite.config.ts. */
declare module 'virtual:diagram-files' {
  export interface DiagramFile {
    /** path inside docs/diagrams/views, e.g. "system-map.html" or "png/1-system-areas.png" */
    name: string
    kind: 'html' | 'png' | 'drawio'
    size: number
    /** ISO time of the last change on disk */
    modified: string
  }
  const files: DiagramFile[]
  export default files
}
