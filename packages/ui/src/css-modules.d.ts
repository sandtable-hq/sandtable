// CSS modules, for type-checking this package on its own. Vite's client types
// declare the same module when the web app type-checks the kit.
declare module "*.module.css" {
  const classes: { readonly [key: string]: string };
  export default classes;
}
