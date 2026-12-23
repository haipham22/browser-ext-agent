// vite's ?raw import: the file's text (sidepanel.test.ts)
declare module '*.html?raw' {
  const text: string;
  export default text;
}
