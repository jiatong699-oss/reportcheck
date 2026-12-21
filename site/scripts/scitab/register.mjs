// node --import ./site/scripts/scitab/register.mjs: see resolve.mjs.
import { register } from 'node:module';

register('./resolve.mjs', import.meta.url);
