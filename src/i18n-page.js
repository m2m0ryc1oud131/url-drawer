/**
 * @fileoverview Standalone page bootstrap (CSP-safe external module) for pages
 * like `privacy.html` that want live theme and language synchronization.
 */

import { installTheme } from './theme.js';
import { installI18n } from './i18n.js';

installTheme();
installI18n();
