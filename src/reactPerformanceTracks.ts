// Turns off React 19.2's dev-only "Components" performance track. Import
// this module before react-dom and call restoreConsoleTimeStamp() once
// react-dom has loaded.
//
// Why: in development React logs every re-render with changed props to the
// Chrome performance timeline, and for each one it deep-diffs the old and new
// props (three levels deep, every key and array index) and hands the result
// to performance.measure(), which structured-clones it. An annotation list
// is an array of objects with point arrays, so deleting one annotation
// shifts every later index and the diff grows to (annotations x points)
// entries for each component that receives the list. With large imported
// segmentations that blocks the main thread and then fails with
// "DataCloneError: ... out of memory". The throw happens inside React's
// commit, which leaves React's internal execution context set, so every later
// update fails with "Should not already be working" and the app hangs.
// Production builds never log these entries.
//
// React decides once, when react-dom evaluates, whether user timing is
// available (`typeof console.timeStamp === "function"`). Hiding
// console.timeStamp only while react-dom loads disables the track for good
// without taking the function away from anything else.
const consoleTimeStamp = console.timeStamp

if (import.meta.env.DEV) {
  const writableConsole: { timeStamp?: typeof console.timeStamp } = console
  writableConsole.timeStamp = undefined
}

export function restoreConsoleTimeStamp(): void {
  console.timeStamp = consoleTimeStamp
}
