<script lang="ts">
  import type { DocxBlock, DocxInline, Mark } from '../../../lib/ooxml/docx';
  import Self from './DocxBlocks.svelte';

  interface Props {
    blocks: DocxBlock[];
    /** `blob:` URLs of the package images, by entry name. */
    images: ReadonlyMap<string, string>;
    /** The revision or comment in focus (`r…` or `c…`). */
    active: string;
    onPick: (key: string) => void;
  }
  let { blocks, images, active, onPick }: Props = $props();

  function pick(event: MouseEvent, key: string): void {
    event.stopPropagation();
    onPick(key);
  }
</script>

{#snippet piece(item: DocxInline)}
  {#if item.type === 'text'}
    <span
      class="run"
      class:bold={item.bold}
      class:italic={item.italic}
      class:underline={item.underline}
      class:strike={item.strike}
      class:super={item.vertical === 'super'}
      class:sub={item.vertical === 'sub'}>{item.text}</span>
  {:else if item.type === 'image'}
    {#if images.get(item.path)}
      <img src={images.get(item.path)} alt={item.alt} style:width={item.width ? `${item.width}px` : undefined} />
    {:else}
      <span class="noimage">{item.alt || '▧'}</span>
    {/if}
  {:else}
    <div class="box"><Self blocks={item.blocks} {images} {active} {onPick} /></div>
  {/if}
{/snippet}

{#snippet marked(item: DocxInline, change: Mark | undefined)}
  {#if !change}
    {@render piece(item)}
  {:else if change.kind === 'insert'}
    <!-- The cards in the list are the keyboard path to the same revision. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions, a11y_no_static_element_interactions -->
    <ins data-key={change.key} class:active={active === change.key} onclick={(event) => pick(event, change.key)}>{@render piece(item)}</ins>
  {:else if change.kind === 'delete'}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions, a11y_no_static_element_interactions -->
    <del data-key={change.key} class:active={active === change.key} onclick={(event) => pick(event, change.key)}>{@render piece(item)}</del>
  {:else}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions, a11y_no_static_element_interactions -->
    <span class="format" data-key={change.key} class:active={active === change.key} onclick={(event) => pick(event, change.key)}>{@render piece(item)}</span>
  {/if}
{/snippet}

{#each blocks as block, index (index)}
  {#if block.type === 'p'}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      class="paragraph"
      role={block.heading ? 'heading' : undefined}
      aria-level={block.heading || undefined}
      data-heading={block.heading || undefined}
      data-key={block.change?.key}
      data-change={block.change?.kind}
      class:active={block.change !== undefined && active === block.change.key}
      style:text-align={block.align}
      style:padding-inline-start={block.marker ? `${(block.level + 1) * 1.6}em` : undefined}
      onclick={block.change ? (event) => pick(event, block.change!.key) : undefined}
    >
      {#if block.marker}<span class="marker">{block.marker}</span>{/if}
      {#each block.inlines as item, at (at)}
        {#if item.type === 'text' && item.comment !== undefined}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
          <mark data-key={`c${item.comment}`} class:active={active === `c${item.comment}`} onclick={(event) => pick(event, `c${item.comment}`)}>{@render marked(item, item.change)}</mark>
        {:else}
          {@render marked(item, item.type === 'box' ? undefined : item.change)}
        {/if}
      {/each}
      {#if block.change && block.change.kind !== 'format'}<span class="pilcrow" aria-hidden="true">¶</span>{/if}
    </div>
  {:else}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <table data-key={block.change?.key} data-change={block.change?.kind} onclick={block.change ? (event) => pick(event, block.change!.key) : undefined}>
      <tbody>
        {#each block.rows as row, rowIndex (rowIndex)}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
          <tr data-key={row.change?.key} data-change={row.change?.kind} class:active={row.change !== undefined && active === row.change.key} onclick={row.change ? (event) => pick(event, row.change!.key) : undefined}>
            {#each row.cells as cell, cellIndex (cellIndex)}
              <td colspan={cell.span} data-key={cell.change?.key} data-change={cell.change?.kind}>
                <Self blocks={cell.blocks} {images} {active} {onPick} />
              </td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
{/each}

<style>
  .paragraph {
    min-height: 1.5em;
    margin: 0 0 0.5em;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  [data-heading] { font-weight: var(--piui-weight-semibold); }
  [data-heading='1'] { font-size: 1.6em; }
  [data-heading='2'] { font-size: 1.35em; }
  [data-heading='3'] { font-size: 1.15em; }
  .marker { display: inline-block; min-width: 1.6em; margin-inline-start: -1.6em; }
  .bold { font-weight: var(--piui-weight-semibold); }
  .italic { font-style: italic; }
  .underline { text-decoration: underline; }
  .strike { text-decoration: line-through; }
  .super { font-size: 0.75em; vertical-align: super; }
  .sub { font-size: 0.75em; vertical-align: sub; }
  ins { color: var(--piui-success-text); text-decoration: underline; cursor: pointer; }
  del { color: var(--piui-danger-text); text-decoration: line-through; cursor: pointer; }
  .format { text-decoration: underline dotted; cursor: pointer; }
  .pilcrow { margin-inline-start: 2px; opacity: 0.7; user-select: none; }
  [data-change='insert'] > .pilcrow { color: var(--piui-success-text); }
  [data-change='delete'] > .pilcrow { color: var(--piui-danger-text); text-decoration: line-through; }
  [data-change='format'] { text-decoration: underline dotted; }
  mark { background: var(--piui-warning-surface); color: inherit; cursor: pointer; }
  .active { outline: 2px solid var(--piui-focus); outline-offset: 1px; }
  table { width: 100%; margin: 0 0 0.5em; border-collapse: collapse; }
  td { padding: 4px 8px; border: 1px solid var(--piui-border); vertical-align: top; }
  tr[data-change='insert'] > td, table[data-change='insert'] td, td[data-change='insert'] { background: var(--piui-success-surface); }
  tr[data-change='delete'] > td, table[data-change='delete'] td, td[data-change='delete'] { background: var(--piui-danger-surface); text-decoration: line-through; }
  img { max-width: 100%; height: auto; vertical-align: middle; }
  .box { margin: var(--piui-space-2) 0; padding: var(--piui-space-2); border: 1px solid var(--piui-border-subtle); white-space: normal; }
  .noimage { color: var(--piui-text-muted); }
</style>
