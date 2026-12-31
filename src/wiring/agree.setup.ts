/** Loaded before every unit test: what the application writes as an error, like two views that disagree, makes the test fail. */
const write = console.error
console.error = (...said: unknown[]) => {
  write(...said)
  throw new Error(said.join(' '))
}
