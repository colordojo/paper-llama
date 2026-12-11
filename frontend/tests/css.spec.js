import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '..');
const styleCssPath = path.join(frontendDir, 'assets', 'style.css');

// Non-CSS marker classes used as Vue/Tailwind group markers or test query hooks.
const NON_UTILITY_MARKER_CLASSES = new Set([
    'group',
    'modal-confirm',
    'modal-close',
    'error-banner',
    'message-banner',
    'setup-error-banner'
]);

const POSITIONED_CLASSES = new Set(['relative', 'fixed', 'absolute', 'sticky']);

function collectTemplateFiles(dir, results = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name !== 'tests') {
                collectTemplateFiles(fullPath, results);
            }
        } else if (entry.name.endsWith('.js') || entry.name.endsWith('.html')) {
            results.push(fullPath);
        }
    }
    return results;
}

function extractCompiledClasses(css) {
    const classes = new Set();
    const selectorRegex = /\.((?:[a-zA-Z0-9_-]|\\.)+)/g;
    let match;
    while ((match = selectorRegex.exec(css)) !== null) {
        const raw = match[1];
        if (/^\d/.test(raw)) {
            continue;
        }
        classes.add(raw.replace(/\\(.)/g, '$1'));
    }
    return classes;
}

function findClassDeclarations(css, className) {
    const cssEscaped = className.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
    const regexSource = '\\.' + cssEscaped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}';
    const ruleRegex = new RegExp(regexSource, 'g');
    const declarations = [];
    let match;
    while ((match = ruleRegex.exec(css)) !== null) {
        declarations.push(match[1]);
    }
    return declarations;
}

function extractTemplateClasses(source) {
    const classes = new Set();
    const addTokens = (str) => {
        for (const token of str.trim().split(/\s+/)) {
            if (token) {
                classes.add(token);
            }
        }
    };

    const staticClassRegex = /(?:^|[\s<])class="([^"]+)"/g;
    let match;
    while ((match = staticClassRegex.exec(source)) !== null) {
        addTokens(match[1]);
    }

    const dynamicClassRegex = /:class="([^"]+)"/g;
    while ((match = dynamicClassRegex.exec(source)) !== null) {
        const expr = match[1].trim();
        let subMatch;

        // Object syntax: { 'class-a class-b': condition }
        const objectKeyRegex = /'([^']+)'\s*:/g;
        while ((subMatch = objectKeyRegex.exec(expr)) !== null) {
            addTokens(subMatch[1]);
        }

        // Ternary syntax: cond ? 'class-a' : 'class-b'
        const ternaryBranchRegex = /[?:]\s*'([^']+)'/g;
        while ((subMatch = ternaryBranchRegex.exec(expr)) !== null) {
            addTokens(subMatch[1]);
        }

        // Array syntax: ['class-a', cond ? 'class-b' : 'class-c']
        if (expr.startsWith('[')) {
            const arrayItemRegex = /(?:^\[\s*|,\s*)'([^']+)'/g;
            while ((subMatch = arrayItemRegex.exec(expr)) !== null) {
                addTokens(subMatch[1]);
            }
        }
    }

    return classes;
}

function isSemiTransparentBackground(declarations) {
    return declarations.some((decl) => {
        if (!decl.includes('background-color:')) {
            return false;
        }
        if (decl.includes('transparent')) {
            return true;
        }
        const hex8 = decl.match(/#([0-9a-fA-F]{8})\b/);
        if (hex8 && hex8[1].slice(6).toLowerCase() !== 'ff') {
            return true;
        }
        return /(?:rgba|hsla|oklch)\([^)]*(?:\/|,)\s*(?:0?\.\d+|\d+%)\s*\)/.test(decl);
    });
}

function hasPositiveZIndex(css, classList) {
    return Array.from(classList).some((cls) => {
        if (!cls.startsWith('z-')) {
            return false;
        }
        return findClassDeclarations(css, cls).some((decl) => {
            const zMatch = decl.match(/z-index:\s*(\d+)/);
            return zMatch && Number(zMatch[1]) > 0;
        });
    });
}

describe('Compiled Tailwind CSS & Modal Stacking Contracts', () => {
    const styleCss = fs.readFileSync(styleCssPath, 'utf8');
    const compiledClasses = extractCompiledClasses(styleCss);
    const templateFiles = collectTemplateFiles(frontendDir);

    it('compiles every utility class used in HTML and Vue templates into style.css', () => {
        const missing = [];

        for (const filePath of templateFiles) {
            const relPath = path.relative(frontendDir, filePath);
            const source = fs.readFileSync(filePath, 'utf8');
            for (const cls of extractTemplateClasses(source)) {
                if (!compiledClasses.has(cls) && !NON_UTILITY_MARKER_CLASSES.has(cls)) {
                    missing.push(`${relPath}: ${cls}`);
                }
            }
        }

        expect(missing).toEqual([]);
    });

    it('ensures every modal dialog has a semi-transparent backdrop and a positively stacked content panel', () => {
        let dialogCount = 0;

        for (const filePath of templateFiles) {
            const relPath = path.relative(frontendDir, filePath);
            const source = fs.readFileSync(filePath, 'utf8');
            if (!source.includes('role="dialog"')) {
                continue;
            }

            const templateMatch = filePath.endsWith('.html')
                ? [null, source]
                : source.match(/template:\s*`([\s\S]*?)`/);
            expect(templateMatch, `Could not extract template from ${relPath}`).not.toBeNull();

            const doc = new DOMParser().parseFromString(templateMatch[1], 'text/html');
            const dialogs = doc.querySelectorAll('[role="dialog"]');

            for (const dialog of dialogs) {
                dialogCount += 1;

                const backdrops = Array.from(dialog.querySelectorAll('div')).filter(
                    (el) =>
                        el !== dialog &&
                        el.classList.contains('fixed') &&
                        el.classList.contains('inset-0')
                );
                expect(
                    backdrops.length,
                    `${relPath}: modal dialog must define a fixed inset-0 backdrop`
                ).toBeGreaterThan(0);

                for (const backdrop of backdrops) {
                    const bgClasses = Array.from(backdrop.classList).filter((c) =>
                        c.startsWith('bg-')
                    );
                    const hasTransparentBg = bgClasses.some((bgCls) =>
                        isSemiTransparentBackground(findClassDeclarations(styleCss, bgCls))
                    );
                    expect(
                        hasTransparentBg,
                        `${relPath}: modal backdrop (${bgClasses.join(' ')}) must compile to a semi-transparent background-color in style.css`
                    ).toBe(true);

                    // Sibling content panel must establish a positioned stacking context above the fixed backdrop
                    const siblingPanels = Array.from(backdrop.parentElement.children).filter(
                        (el) => el !== backdrop && el.tagName === 'DIV'
                    );
                    expect(
                        siblingPanels.length,
                        `${relPath}: expected a sibling dialog panel <div> next to the backdrop`
                    ).toBeGreaterThan(0);

                    for (const panel of siblingPanels) {
                        const isPositioned = Array.from(panel.classList).some((c) =>
                            POSITIONED_CLASSES.has(c)
                        );
                        expect(
                            isPositioned,
                            `${relPath}: modal panel must have explicit positioning (e.g. "relative") so it does not render behind the fixed backdrop in Tailwind v4`
                        ).toBe(true);

                        expect(
                            hasPositiveZIndex(styleCss, panel.classList),
                            `${relPath}: modal panel must have a positive z-* utility (e.g. "z-10") compiled in style.css`
                        ).toBe(true);
                    }
                }
            }
        }

        expect(dialogCount).toBeGreaterThanOrEqual(2);
    });
});
