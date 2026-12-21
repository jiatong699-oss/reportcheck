// Lets node load the site's modules as the browser build does: a relative import written without its extension
// ("./csv") is tried as "./csv.ts". Registered by register.mjs (node --import).
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) return next(specifier + '.ts', context);
    throw error;
  }
}
