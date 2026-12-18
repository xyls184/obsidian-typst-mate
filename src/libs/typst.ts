import { transfer } from 'comlink';
import { type CachedMetadata, getAllTags, MarkdownView, Notice, Platform, requestUrl, type TFile } from 'obsidian';
import pako from 'pako';
import untar from 'untar-sync';

import { DEFAULT_FONT_SIZE, findRelaxedInlineMath } from '@/constants';
import { extractPreviewPackages } from '@/utils/previewPackages';

export { extractPreviewPackages };

import { DEFAULT_SETTINGS, type Settings } from '@/data/settings';
import { getActiveRegion } from '@/editor/shared/utils/core';
import { t } from '@/i18n';
import type ObsidianTypstMate from '@/main';
import TypstSVGElement from '@/ui/elements/SVG';
import { overwriteCustomElements } from '@/utils/custromElementRegistry';
import { unzip, zip } from '@/utils/packageCompressor';
import { expandHierarchicalTags } from '@/utils/tags';

import { format, getEffectiveProcessor } from './format';
import type { Processor, ProcessorKind } from './processor';
import type { PackageSpec, SVGResult } from './worker';

import './typst.css';

const re = /\n([ \t]*> )/g;

/** Upper bound for cached SVG results (~10 KB each). */
const getSvgCacheLimit = () => (Platform.isMobile ? 256 : 512);

interface MobileRenderTask {
  code: string;
  ndir: string;
  kind: string;
  key: string;
  epoch: number;
  resolve: (result: SVGResult) => void;
  reject: (err: unknown) => void;
}

export default class TypstManager {
  plugin: ObsidianTypstMate;
  ready = false;

  beforeKind?: ProcessorKind;
  beforeProcessor?: Processor;
  beforeSource?: string;
  beforeElement: HTMLElement = document.createElement('span');
  lastStateHash?: string;

  preamble: string = '';
  cjkPreamble: string = '';
  tagFiles: Set<string> = new Set();
  currentNoteWidth?: string;

  private svgCache = new Map<string, SVGResult>();
  private pendingSvg = new Map<string, Promise<SVGResult>>();
  private svgEpoch = 0;
  private readyResolvers: (() => void)[] = [];
  private fileRefreshTimers = new Map<string, number>();
  private loadedPackages = new Set<string>();
  private pendingPackageDownloads = new Map<string, Promise<boolean>>();
  private mobileRenderQueue: MobileRenderTask[] = [];
  private mobileRenderRafId: number | null = null;
  private mobileRenderTimerId: number | null = null;

  constructor(plugin: ObsidianTypstMate) {
    this.plugin = plugin;
  }

  /**
   * Drops every cached SVG. Call whenever the Typst world changes (fonts,
   * packages, tag files, offset) or the formatted source would no longer be
   * unique.
   */
  clearSvgCache() {
    this.svgEpoch++;
    this.svgCache.clear();
    this.pendingSvg.clear();
  }

  /**
   * Renders an already formatted document through the worker, reusing a
   * previous result for the same source. CodeMirror recreates widgets while
   * scrolling, so without this the same formula is recompiled every time it
   * re-enters the viewport.
   */
  svg(code: string, ndir: string, kind: string): SVGResult | Promise<SVGResult> {
    const key = `${kind}\0${ndir}\0${code}`;

    const cached = this.svgCache.get(key);
    if (cached) {
      // Refresh LRU position.
      this.svgCache.delete(key);
      this.svgCache.set(key, cached);
      return cached;
    }

    const pending = this.pendingSvg.get(key);
    if (pending) return pending;

    if (!this.plugin.worker && Platform.isMobile) {
      const epoch = this.svgEpoch;
      const request = new Promise<SVGResult>((resolve, reject) => {
        this.mobileRenderQueue.push({ code, ndir, kind, key, epoch, resolve, reject });
        this.scheduleMobileRender();
      });
      this.pendingSvg.set(key, request);
      return request;
    }

    const result = this.plugin.typst.svg(code, ndir, kind, '');
    if (!(result instanceof Promise)) return this.storeSvg(key, result);

    const epoch = this.svgEpoch;
    const request = result.then(
      (value) => {
        // The world changed while this request was in flight.
        if (epoch !== this.svgEpoch) return value;

        this.pendingSvg.delete(key);
        return this.storeSvg(key, value);
      },
      (err) => {
        if (epoch === this.svgEpoch) this.pendingSvg.delete(key);
        throw err;
      },
    );
    this.pendingSvg.set(key, request);
    return request;
  }

  private scheduleMobileRender() {
    if (this.mobileRenderRafId !== null || this.mobileRenderTimerId !== null) return;

    const run = () => {
      this.mobileRenderRafId = null;
      this.mobileRenderTimerId = null;
      void this.drainMobileRenderQueue();
    };

    if (typeof requestAnimationFrame === 'function') {
      this.mobileRenderRafId = requestAnimationFrame(run);
    } else {
      this.mobileRenderTimerId = window.setTimeout(run, 0);
    }
  }

  private async drainMobileRenderQueue() {
    const budgetMs = 12;
    const start = performance.now();

    while (this.mobileRenderQueue.length > 0) {
      const task = this.mobileRenderQueue.shift()!;
      try {
        const value = await this.compileSvgWithPackageRetry(task.code, task.ndir, task.kind);
        if (task.epoch === this.svgEpoch) {
          this.pendingSvg.delete(task.key);
          this.storeSvg(task.key, value);
        }
        task.resolve(value);
      } catch (err) {
        if (task.epoch === this.svgEpoch) this.pendingSvg.delete(task.key);
        task.reject(err);
      }

      if (performance.now() - start >= budgetMs) break;
    }

    if (this.mobileRenderQueue.length > 0) this.scheduleMobileRender();
  }

  private async compileSvgWithPackageRetry(code: string, ndir: string, kind: string): Promise<SVGResult> {
    try {
      return await this.plugin.typst.svg(code, ndir, kind, '');
    } catch (err) {
      const missing = extractPreviewPackages(code).filter(
        (spec) => !this.loadedPackages.has(`${spec.namespace}/${spec.name}/${spec.version}`),
      );
      if (missing.length > 0 && (await this.ensurePreviewPackages(missing))) {
        return await this.plugin.typst.svg(code, ndir, kind, '');
      }
      throw err;
    }
  }

  private storeSvg(key: string, result: SVGResult): SVGResult {
    const limit = getSvgCacheLimit();
    while (this.svgCache.size >= limit) {
      const oldest = this.svgCache.keys().next().value;
      if (oldest === undefined) break;
      this.svgCache.delete(oldest);
    }
    this.svgCache.set(key, result);
    return result;
  }

  dispose() {
    for (const timer of this.fileRefreshTimers.values()) window.clearTimeout(timer);
    this.fileRefreshTimers.clear();
    if (this.mobileRenderRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.mobileRenderRafId);
      this.mobileRenderRafId = null;
    }
    if (this.mobileRenderTimerId !== null) {
      window.clearTimeout(this.mobileRenderTimerId);
      this.mobileRenderTimerId = null;
    }
    this.mobileRenderQueue.length = 0;
  }

  whenReady(): Promise<void> {
    if (this.ready) return Promise.resolve();

    return new Promise<void>((resolve) => {
      this.readyResolvers.push(resolve);
    });
  }

  private markReady() {
    this.ready = true;
    for (const resolve of this.readyResolvers.splice(0)) resolve();
  }

  async init() {
    this.clearSvgCache();
    this.loadedPackages.clear();
    this.ready = false;
    this.plugin.updateCrashStatus(true);
    this.updateNoteWidth();

    const baseFontSize = this.plugin.app.vault.config?.baseFontSize ?? DEFAULT_FONT_SIZE;
    if (!this.plugin.worker) {
      const resourceUrl = this.plugin.app.vault.adapter.getResourcePath(this.plugin.wasmPath);
      try {
        await this.plugin.typst.init(resourceUrl, baseFontSize, this.plugin.settings.offset);
      } catch {
        const wasm = await this.plugin.app.vault.adapter.readBinary(this.plugin.wasmPath);
        await this.plugin.typst.init(wasm, baseFontSize, this.plugin.settings.offset);
      }
    } else {
      const wasm = await this.plugin.app.vault.adapter.readBinary(this.plugin.wasmPath);
      await this.plugin.typst.init(transfer(wasm, [wasm]), baseFontSize, this.plugin.settings.offset);
    }

    const fontListing = await this.plugin.app.vault.adapter
      .list(this.plugin.fontsDirNPath)
      .catch(() => ({ files: [] as string[], folders: [] as string[] }));
    const fontPaths = fontListing.files.filter(
      (file) =>
        file.endsWith('.font') ||
        file.endsWith('.otf') ||
        file.endsWith('.otc') ||
        file.endsWith('.ttf') ||
        file.endsWith('.ttc'),
    );
    const fonts = (
      await Promise.all(
        fontPaths.map((fontPath) =>
          this.plugin.app.vault.adapter.readBinary(fontPath).catch(() => {
            new Notice(t('notices.failedToLoadFont', { name: fontPath.split('/').pop() ?? fontPath }));
          }),
        ),
      )
    ).filter((font) => font !== undefined);

    const kind = ['inline', 'display', 'codeblock'];
    if (this.plugin.excalidrawPluginInstalled) kind.push('excalidraw');

    // キャッシュ
    const sources: Map<string, Uint8Array> = new Map();
    if (!this.plugin.settings.disablePackageCache) {
      const cacheListing = await this.plugin.app.vault.adapter
        .list(this.plugin.cachesDirNPath)
        .catch(() => ({ files: [] as string[], folders: [] as string[] }));
      const cachePaths = cacheListing.files.filter((file) => file.endsWith('.cache'));
      for (const cachePath of cachePaths) {
        try {
          const cacheMap = unzip(await this.plugin.app.vault.adapter.readBinary(cachePath));
          for (const [path, data] of cacheMap) {
            sources.set(`@${path}`, new Uint8Array(data!));
            const parts = path.split('/');
            if (parts.length >= 3) this.loadedPackages.add(`${parts[0]}/${parts[1]}/${parts[2]}`);
          }
        } catch {
          new Notice(t('notices.failedToLoadCache', { name: cachePath.split('/').pop() ?? cachePath }));
        }
      }
    }

    const files = await this.collectTagFiles();
    const preambleSpecs = [
      ...extractPreviewPackages(this.plugin.settings.preamble),
      ...Array.from(files.values()).flatMap((content) => extractPreviewPackages(content)),
    ];
    await this.ensurePreviewPackages(preambleSpecs, sources);

    if (this.plugin.settings.skipPreparationWaiting) {
      const result = this.plugin.typst.store({
        fonts,
        sources,
        files,
      });
      this.clearSvgCache();
      if (result instanceof Promise) {
        result.then(async () => {
          await this.prepareCjkFont();
          this.markReady();
          this.plugin.updateCrashStatus(false);
          this.renderWaitingElements();
        });
      } else {
        await this.prepareCjkFont();
        this.markReady();
        this.plugin.updateCrashStatus(false);
        this.renderWaitingElements();
      }
    } else {
      await this.plugin.typst.store({ fonts, sources, files });
      this.clearSvgCache();
      await this.prepareCjkFont();

      this.markReady();
      this.plugin.updateCrashStatus(false);
      this.renderWaitingElements();
    }
  }

  private renderWaitingElements() {
    const waitingElements = document.querySelectorAll('.typstmate-waiting');
    for (const el of waitingElements) {
      const content = el.textContent ?? '';
      const kind = el.getAttribute('kind');
      if (!kind) continue;

      const file = this.plugin.app.workspace.getActiveFile();
      const ndir = file?.parent ? ctxToNDir(file.path) : '/';
      const npath = file?.path;

      el.classList.remove('typstmate-waiting');
      el.empty();
      this.render(content, el, kind, ndir, npath);
    }
  }

  /**
   * Uses an already loaded CJK-capable font, or loads one from the OS on
   * desktop. The detected family is exposed to Typst as a math text fallback.
   */
  private async prepareCjkFont() {
    this.cjkPreamble = '';

    let family: string | null = null;
    try {
      family = await this.plugin.typst.findCjkFamily();
    } catch (err) {
      console.error('TypstMate: failed to query CJK font', err);
    }

    if (!family) {
      const data = this.loadSystemCjkFont();
      if (data) {
        try {
          await this.plugin.typst.store({ fonts: [data], sources: new Map(), files: new Map() });
          this.clearSvgCache();
          family = await this.plugin.typst.findCjkFamily();
        } catch (err) {
          console.error('TypstMate: failed to load system CJK font', err);
        }
      }
    }

    if (family)
      this.cjkPreamble = `#show math.text: set text(font: ("New Computer Modern", ${JSON.stringify(family)}))`;
  }

  /** Reads a CJK font from the host font directory. Desktop only. */
  private loadSystemCjkFont(): ArrayBuffer | undefined {
    const { fs, path, os } = this.plugin;
    if (!fs || !path) return undefined;

    const home = os?.homedir() ?? '';
    const candidates: string[] = [];

    if (process.platform === 'win32') {
      const winDir = process.env.WINDIR ?? 'C:\\Windows';
      const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
      const systemFonts = path.join(winDir, 'Fonts');
      const userFonts = path.join(localAppData, 'Microsoft', 'Windows', 'Fonts');
      for (const dir of [systemFonts, userFonts])
        candidates.push(
          path.join(dir, 'NotoSerifSC-VF.ttf'),
          path.join(dir, 'NotoSansSC-VF.ttf'),
          path.join(dir, 'msyh.ttc'),
          path.join(dir, 'simsun.ttc'),
          path.join(dir, 'simhei.ttf'),
          path.join(dir, 'Deng.ttf'),
        );
    } else if (process.platform === 'darwin') {
      candidates.push(
        '/System/Library/Fonts/PingFang.ttc',
        '/System/Library/Fonts/STHeiti Light.ttc',
        '/System/Library/Fonts/Supplemental/Songti.ttc',
        '/Library/Fonts/Arial Unicode.ttf',
        path.join(home, 'Library', 'Fonts', 'NotoSansCJK-Regular.ttc'),
      );
    } else {
      candidates.push(
        '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
        '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',
        '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
        '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
        '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
        path.join(home, '.local', 'share', 'fonts', 'NotoSansCJK-Regular.ttc'),
      );
    }

    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const buffer = fs.readFileSync(candidate);
        return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
      } catch {}
    }

    return undefined;
  }

  registerOnce() {
    overwriteCustomElements('typstmate-svg', TypstSVGElement);

    // コードブロックプロセッサーをオーバライド
    for (const processor of this.plugin.settings.processor.codeblock?.processors ?? []) {
      try {
        this.plugin.registerMarkdownCodeBlockProcessor(processor.id, (source, el, ctx) => {
          if (!this.ready) {
            el.textContent = source;
            el.addClass('typstmate-waiting');
            el.setAttribute('kind', processor.id);

            return Promise.resolve(el as HTMLElement);
          }

          const npath = ctx.sourcePath;
          const ndir = ctxToNDir(npath);

          return Promise.resolve(this.render(source, el, processor.id, ndir, npath));
        });
      } catch {
        new Notice(t('notices.alreadyRegisteredCodeblock', { id: processor.id }));
      }
    }

    // Handle embeds separately, since they don't share the same frontmatter
    this.plugin.registerMarkdownPostProcessor((el, ctx) => {
      const isEmbed = ctx.sourcePath !== this.plugin.app.workspace.getActiveFile()?.path;
      if (!isEmbed) return;
      const math = el.querySelectorAll('.math');

      for (const mel of math) {
        const inline = mel.hasClass('math-inline');
        const text = mel.textContent;
        mel.setText('');
        const container = document.createElement('mjx-container');
        container.className = 'Mathjax';
        container.setAttribute('jax', 'CHTML');
        const ndir = ctxToNDir(ctx.sourcePath);

        mel.replaceChildren(this.render(text, container, inline ? 'inline' : 'display', ndir, ctx.sourcePath));

        mel.setAttribute('contenteditable', 'false');
        mel.addClass('is-loaded');
      }
    }, -100);

    // Relaxed inline math (`$ ... $`) for reading view. Obsidian's parser
    // leaves these as text because the closing `$` is preceded by a space.
    this.plugin.registerMarkdownPostProcessor((el, ctx) => {
      if (!this.ready) return;
      this.renderRelaxedInlineMath(el, ctx.sourcePath);
    });

    // MathJax をオーバライド
    window.MathJax!.tex2chtml = (e: string, r: { display?: boolean }) => {
      // タグ名，クラス名，属性がこれ以外だと認識されないない
      const container = document.createElement('mjx-container');
      container.className = 'Mathjax';
      container.setAttribute('jax', 'CHTML');

      if (!this.ready) {
        container.textContent = e;
        container.addClass('typstmate-waiting');
        container.setAttribute('kind', r.display ? 'display' : 'inline');

        return container;
      }

      const file = this.plugin.app.workspace.getActiveFile();
      const ndir = file?.parent ? ctxToNDir(file.path) : '/';
      const npath = file?.path;

      return this.render(e, container, r.display ? 'display' : 'inline', ndir, npath);
    };
  }

  private renderRelaxedInlineMath(el: HTMLElement, sourcePath: string) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue?.includes('$')) return NodeFilter.FILTER_REJECT;

        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('code, pre, .math, mjx-container, .typstmate-relaxed-inline-math, .typstmate-inline'))
          return NodeFilter.FILTER_REJECT;

        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const textNodes: Text[] = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode as Text);

    const ndir = ctxToNDir(sourcePath);
    for (const node of textNodes) {
      const text = node.nodeValue!;
      const matches = findRelaxedInlineMath(text);
      if (matches.length === 0) continue;

      const fragment = document.createDocumentFragment();
      let lastIndex = 0;

      for (const match of matches) {
        fragment.append(text.slice(lastIndex, match.index));

        const container = document.createElement('span');
        container.className = 'typstmate-relaxed-inline-math';
        this.render(match.code, container, 'inline', ndir, sourcePath);
        fragment.append(container);

        lastIndex = match.index + match.length;
      }

      fragment.append(text.slice(lastIndex));
      node.replaceWith(fragment);
    }
  }

  render(code: string, containerEl: Element, kind: string, ndir: string, npath?: string): HTMLElement {
    if (npath) {
      const cache = this.plugin.app.metadataCache.getCache(npath);
      if (cache) {
        if ((kind === 'inline' || kind === 'display') && cache?.frontmatter?.['math-engine'] === 'mathjax')
          return this.plugin.originalTex2chtml(code, {
            display: kind !== 'inline',
          });
        this.syncFileCache(cache);
      }
    }

    // プロセッサーを決定
    let processor: Processor;
    switch (kind) {
      case 'inline':
      case 'display': {
        const { eqStart, eqEnd, processor: processor_ } = extarctCMMath(this.plugin.settings, code, kind === 'display');
        if (eqEnd !== 0) code = code.slice(eqStart, -eqEnd);
        else code = code.slice(eqStart);
        processor = processor_;

        break;
      }
      case 'excalidraw':
        processor =
          this.plugin.settings.processor.excalidraw?.processors.find((p) => code.startsWith(`${p.id}`)) ??
          DEFAULT_SETTINGS.processor.excalidraw?.processors.at(-1)!;
        if (processor.id.length !== 0) code = code.slice(processor.id.length);

        break;
      default:
        processor =
          this.plugin.settings.processor.codeblock?.processors.find((p) => p.id === kind) ??
          DEFAULT_SETTINGS.processor.codeblock?.processors.at(-1)!;

        if (processor.styling === 'codeblock') {
          containerEl.addClass('HyperMD-codeblock', 'HyperMD-codeblock-bg');
          containerEl = containerEl.createEl('code');
        }

        kind = 'codeblock';
    }

    processor = getEffectiveProcessor(this.plugin.settings, kind as ProcessorKind, processor);

    const prevProcessorId = this.beforeProcessor?.id;
    this.beforeProcessor = processor;
    if (processor.renderingEngine === 'mathjax') {
      if (this.plugin.settings.applyProcessorToMathJax) code = processor.format.replace('{CODE}', code);
      return this.plugin.originalTex2chtml(code, {
        display: kind !== 'inline',
      });
    }
    containerEl.addClass(`typstmate-${kind}`, `typstmate-style-${processor.styling}`, `typstmate-id-${processor.id}`);

    // レンダリング
    const typstSVGEl = document.createElement('typstmate-svg') as TypstSVGElement;
    typstSVGEl.plugin = this.plugin;
    typstSVGEl.kind = kind as ProcessorKind;
    typstSVGEl.source = code;
    typstSVGEl.processor = processor;
    typstSVGEl.ndir = ndir;
    typstSVGEl.npath = npath;
    containerEl.appendChild(typstSVGEl);
    // ちらつき防止: 編集中のアクティブ領域または同一ソースのみ前回 SVG を引き継ぐ
    if (
      this.beforeKind === kind &&
      prevProcessorId === processor.id &&
      this.isReuseablePlaceholder(containerEl, kind, code)
    ) {
      typstSVGEl.replaceChildren(this.beforeElement.cloneNode(true));
    }

    this.beforeKind = kind as ProcessorKind;
    this.beforeSource = code;
    this.beforeElement = typstSVGEl;

    typstSVGEl.render();

    return containerEl as HTMLElement;
  }

  private isReuseablePlaceholder(containerEl: Element, kind: string, code: string): boolean {
    if (Platform.isMobile) return this.beforeSource === code;
    if (this.beforeSource === code || containerEl.classList.contains('typstmate-codeblockpreview')) return true;
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const cm = view?.editor?.cm;
    if (!cm) return false;
    const region = getActiveRegion(cm);
    return !!region && region.kind === kind && cm.state.sliceDoc(region.from + region.skip, region.to) === code;
  }

  /**
   * Formats a formula exactly like the on-screen renderer and puts the result
   * in the SVG cache without creating a DOM element.
   */
  precompile(source: string, kind: ProcessorKind, processor: Processor, ndir: string): SVGResult | Promise<SVGResult> {
    const effective = getEffectiveProcessor(this.plugin.settings, kind, processor);
    const { formatted } = format(this.plugin, source, kind, effective);
    return this.svg(formatted, ndir, kind);
  }

  async ensurePreviewPackages(specs: PackageSpec[], targetSources?: Map<string, Uint8Array>): Promise<boolean> {
    if (specs.length === 0) return false;
    let loadedAny = false;
    for (const spec of specs) {
      if (await this.ensurePreviewPackage(spec, targetSources)) loadedAny = true;
    }
    return loadedAny;
  }

  private async ensurePreviewPackage(spec: PackageSpec, targetSources?: Map<string, Uint8Array>): Promise<boolean> {
    const key = `${spec.namespace}/${spec.name}/${spec.version}`;
    if (this.loadedPackages.has(key)) return true;

    const existing = this.pendingPackageDownloads.get(key);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const pkgMap = new Map<string, Uint8Array>();
        const pkgDir = `${this.plugin.packagesDirNPath}/${spec.namespace}/${spec.name}/${spec.version}`;
        const cacheFile = `${this.plugin.cachesDirNPath}/${spec.namespace}_${spec.name}_${spec.version}.cache`;
        const adapter = this.plugin.app.vault.adapter;

        if (!this.plugin.settings.disablePackageCache && (await adapter.exists(cacheFile))) {
          try {
            const cacheMap = unzip(await adapter.readBinary(cacheFile));
            for (const [p, data] of cacheMap) {
              if (data) pkgMap.set(p, new Uint8Array(data));
            }
          } catch {}
        }

        if (pkgMap.size === 0 && (await adapter.exists(pkgDir))) {
          try {
            await this.collectFiles(`${this.plugin.packagesDirNPath}/`, pkgDir, pkgMap);
          } catch {}
        }

        if (pkgMap.size === 0) {
          const url = `https://packages.typst.org/preview/${spec.name}-${spec.version}.tar.gz`;
          const response = await requestUrl({ url });
          if (response.status >= 400) return false;

          const tarArr = pako.ungzip(new Uint8Array(response.arrayBuffer)).buffer;
          const files = untar(tarArr) as {
            name: string;
            buffer: ArrayBuffer;
            type: string;
            linkname?: string;
          }[];

          for (const f of files) {
            if (f.type === '0') {
              pkgMap.set(`${key}/${f.name}`, new Uint8Array(f.buffer));
            }
          }
          for (const f of files) {
            if (f.type === '2' && f.linkname) {
              const target = pkgMap.get(`${key}/${f.linkname}`) ?? pkgMap.get(f.linkname);
              pkgMap.set(`${key}/${f.name}`, target ? new Uint8Array(target) : new Uint8Array(0));
            }
          }

          if (!this.plugin.settings.disablePackageCache && pkgMap.size > 0) {
            await adapter.writeBinary(cacheFile, zip(pkgMap).slice().buffer).catch(() => {});
          }
        }

        if (pkgMap.size === 0) return false;

        const transitiveSpecs: PackageSpec[] = [];
        const decoder = new TextDecoder();
        for (const [p, data] of pkgMap) {
          if (p.endsWith('.typ')) {
            transitiveSpecs.push(...extractPreviewPackages(decoder.decode(data)));
          }
        }

        if (targetSources) {
          for (const [p, data] of pkgMap) targetSources.set(`@${p}`, data);
        } else {
          const atMap = new Map<string, Uint8Array>();
          for (const [p, data] of pkgMap) atMap.set(`@${p}`, data);
          await this.plugin.typst.store({ sources: atMap });
          this.clearSvgCache();
        }

        this.loadedPackages.add(key);

        for (const dep of transitiveSpecs) {
          const depKey = `${dep.namespace}/${dep.name}/${dep.version}`;
          if (!this.loadedPackages.has(depKey)) {
            await this.ensurePreviewPackage(dep, targetSources);
          }
        }

        return true;
      } catch (err) {
        console.error(`TypstMate: failed to load package ${key}`, err);
        return false;
      } finally {
        this.pendingPackageDownloads.delete(key);
      }
    })();

    this.pendingPackageDownloads.set(key, promise);
    return promise;
  }

  private async collectFiles(
    baseDirPath: string,
    dirPath: string,
    map: Map<string, Uint8Array | undefined>,
  ): Promise<void> {
    const { filePaths, folderPaths } = await this.list(dirPath);

    await Promise.all(
      filePaths.map(async (filePath) => {
        try {
          const data = new Uint8Array(await this.readBinary(filePath));
          const key = filePath.startsWith(baseDirPath)
            ? filePath.slice(baseDirPath.length)
            : filePath.replace(baseDirPath, '');
          map.set(key.replace(/^\/+/, ''), data);
        } catch {}
      }),
    );

    for (const folderPath of folderPaths) await this.collectFiles(baseDirPath, folderPath, map);
  }

  async createCache(packageSpec: PackageSpec, store: boolean, targetDirPaths?: string[]) {
    const map = new Map<string, Uint8Array>();

    const baseDirPaths = targetDirPaths ?? this.plugin.localPackagesDirPaths;
    for (const baseDirPath of baseDirPaths) {
      try {
        const baseWithSlash = baseDirPath.endsWith('/') ? baseDirPath : `${baseDirPath}/`;
        await this.collectFiles(
          baseWithSlash,
          `${baseWithSlash}${packageSpec.namespace}/${packageSpec.name}/${packageSpec.version}`,
          map,
        );
      } catch {}
    }

    await this.plugin.app.vault.adapter.writeBinary(
      `${this.plugin.cachesDirNPath}/${packageSpec.namespace}_${packageSpec.name}_${packageSpec.version}.cache`,
      zip(map).slice().buffer,
    );

    const atMap = new Map<string, Uint8Array>();
    for (const [k, v] of map) atMap.set(`@${k}`, v);
    if (store) {
      await this.plugin.typst.store({ sources: atMap });
      this.clearSvgCache();
    }
    this.loadedPackages.add(`${packageSpec.namespace}/${packageSpec.name}/${packageSpec.version}`);

    return atMap;
  }

  private async list(dirPath: string) {
    let filePaths: string[] = [];
    let folderPaths: string[] = [];
    if (this.plugin.path?.isAbsolute(dirPath)) {
      const items = await this.plugin.fs!.promises.readdir(dirPath, { withFileTypes: true });

      for (const item of items) {
        const fullPath = this.plugin.path!.join(dirPath, item.name);
        if (item.isDirectory()) folderPaths.push(fullPath);
        else if (item.isFile()) filePaths.push(fullPath);
      }
    } else {
      const listedFiles = await this.plugin.app.vault.adapter.list(dirPath);
      filePaths = listedFiles.files;
      folderPaths = listedFiles.folders;
    }

    return { filePaths, folderPaths };
  }

  private async readBinary(path: string) {
    const { fs } = this.plugin;

    if (fs) {
      if (this.plugin.path?.isAbsolute(path)) return fs.readFileSync(path);
      return fs.readFileSync(`${this.plugin.baseDirPath}/${path}`);
    }
    return this.plugin.app.vault.adapter.readBinary(path);
  }

  async collectTagFiles() {
    const files: Map<string, string> = new Map();
    if (!this.plugin.settings.importPath) return files;

    const importPath = this.plugin.settings.importPath;
    if (!(await this.plugin.app.vault.adapter.exists(importPath))) return files;

    const filePaths = await this.plugin.app.vault.adapter.list(importPath);

    // Import dependency files
    for (const file of filePaths.files) {
      if (!file.endsWith('.typ')) continue;

      const contents = await this.plugin.app.vault.adapter.read(file);
      files.set(`/${file}`, contents);
    }

    const tags = `${importPath}/tags`;
    if (!filePaths.folders.contains(tags)) return files;

    const list = await this.plugin.app.vault.adapter.list(tags);
    for (const file of list.files) {
      if (!file.endsWith('.typ')) continue;

      const contents = await this.plugin.app.vault.adapter.read(file);
      files.set(`/${file}`, contents);

      // The name so far will be something like tags/tag.subtag.subsub.typ
      // So we remove the folder and the .typ then get the tag back
      this.tagFiles.add(
        file
          .slice(importPath.length + 1) // importPath + "/" の分
          .slice(5) // "tags/" の分
          .slice(0, -4) // ".typ" の分
          .replaceAll('.', '/'),
      );
    }

    return files;
  }

  syncFileCache(cache: CachedMetadata): boolean {
    const imports: string[] = cache.frontmatter?.imports ?? [];
    const definitions: string[] = cache.frontmatter?.definitions ?? [];
    const tags: string[] = [];
    for (const tag of expandHierarchicalTags(getAllTags(cache) ?? [])) if (this.tagFiles.has(tag)) tags.push(tag);

    const currentHash = JSON.stringify([tags, imports, definitions]);
    if (currentHash === this.lastStateHash) return false;
    this.lastStateHash = currentHash;

    this.preamble = '';
    for (const tag of tags)
      this.preamble += `#import "${this.plugin.baseDirPath}/${this.plugin.settings.importPath}/tags/${tag.replaceAll('/', '.')}.typ": *;`;
    // Frontmatter variable definitions
    for (const i of imports) this.preamble += `#import ${i};`;
    for (const d of definitions) this.preamble += `#let ${d};`;

    return true;
  }

  refreshView() {
    this.clearSvgCache();
    const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) return;

    if (view.getMode() === 'preview') {
      view.previewMode.rerender(true);
    } else {
      const svgs = view.contentEl.querySelectorAll('typstmate-svg') as NodeListOf<TypstSVGElement>;
      for (const svg of svgs) svg.render();
    }
  }

  /**
   * Drops the cache and rebuilds every open Markdown view. This is the manual
   * escape hatch after changing global settings; it is intentionally not
   * triggered automatically.
   */
  async refreshAll() {
    this.clearSvgCache();

    const leaves = this.plugin.app.workspace.getLeavesOfType('markdown');
    await Promise.all(
      leaves.map(async (leaf) => {
        const view = leaf.view;
        if (!(view instanceof MarkdownView)) return;

        try {
          if (view.getMode() === 'preview') view.previewMode.rerender(true);
          else await leaf.rebuildView();
        } catch (err) {
          console.error('TypstMate: failed to rebuild view', err);
        }
      }),
    );

    if (!Platform.isMobile && this.plugin.settings.preRenderOnStartup)
      void this.plugin.editorHelper?.precompileActiveNote();
  }

  async refreshUnrenderedViews() {
    const leaves = this.plugin.app.workspace.getLeavesOfType('markdown');
    const hasUnrendered = leaves.some((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return false;

      const containers = view.contentEl.querySelectorAll('mjx-container, .typstmate-waiting');
      for (const el of containers) {
        if (!el.querySelector('typstmate-svg')) return true;
      }
      return false;
    });

    if (hasUnrendered) await this.refreshAll();
  }

  /**
   * Live reload only refreshes reading views of the file that changed. The
   * live-preview editor re-renders just the edited widget itself, so it is
   * deliberately left alone.
   */
  scheduleFileRefresh(file: TFile) {
    if (!this.plugin.settings.liveReload) return;

    const previous = this.fileRefreshTimers.get(file.path);
    if (previous !== undefined) window.clearTimeout(previous);

    const timer = window.setTimeout(() => {
      this.fileRefreshTimers.delete(file.path);

      for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
        const view = leaf.view;
        if (!(view instanceof MarkdownView) || view.file?.path !== file.path) continue;
        if (view.getMode() === 'preview') view.previewMode.rerender(true);
      }
    }, 400);

    this.fileRefreshTimers.set(file.path, timer);
  }

  updateNoteWidth() {
    const profileName = this.plugin.settings.fitToNoteWidthProfile;
    if (profileName !== 'Live') {
      const profile = this.plugin.settings.fitToNoteWidthProfiles.find((p) => p.name === profileName);
      if (profile) {
        this.currentNoteWidth = profile.width;
        return;
      }
    }
    this.currentNoteWidth = undefined;
  }
}

export const extarctCMMath = (settings: Settings, code: string, display: boolean) => {
  let eqStart = 0;
  let eqEnd = 0;

  let processor: Processor;
  if (display) {
    // Display
    code = code.replaceAll('<br>', '​​​​'); // ? 文字の長さを合わせる
    code = code.replace(re, (_, s) => `\n${'​'.repeat(s.length)}`); // ? 文字の長さを合わせる

    // プロセッサー選択
    const processors = settings.processor.display?.processors;
    processor = processors?.find((p) => code.startsWith(p.id)) ?? processors?.at(-1)!;
    if (processor.id.length > 0) eqStart += processor.id.length;
  } else {
    // Inline
    if (code.startsWith('{}')) {
      if (code.startsWith('{} ')) eqStart += 3;
      else eqStart += 2;
    }
    if (code.endsWith('{}')) {
      if (code.endsWith(' {}')) eqEnd += 3;
      else eqEnd += 2;
    }

    // プロセッサー選択
    code = code.slice(eqStart);
    const processors = settings.processor.inline?.processors;
    processor = processors?.find((p) => code.startsWith(`${p.id}:`)) ?? processors.at(-1)!;
    if (processor.id.length > 0) eqStart += processor.id.length + 1; // ? : の分
  }

  return { eqStart, eqEnd, processor };
};

export function getNdirAndNPath(file: TFile | null): { ndir: string; npath?: string } {
  return { ndir: file?.parent ? ctxToNDir(file.path) : '/', npath: file?.path };
}

export function ctxToNDir(s: string): string {
  const i = s.lastIndexOf('/');
  return i === -1 ? '/' : `/${s.slice(0, i + 1)}`;
}
