/** In the place of what jsPDF can load to turn a web page into a PDF, which BreadLoom never asks for: see pnpm-workspace.yaml. */
export default function absent(): never {
  throw new Error('This part of jsPDF is not installed.')
}
