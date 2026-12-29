<script lang="ts">
  import { columnName, type Sheet } from '../../../lib/ooxml/xlsx';

  interface Props {
    sheet: Sheet;
    label: string;
  }
  let { sheet, label }: Props = $props();

  /** Fixed, so only the rows in view are in the DOM. */
  const ROW = 28;
  const OVERSCAN = 10;
  let top = $state(0);
  let height = $state(600);

  const first = $derived(Math.max(0, Math.floor(top / ROW) - OVERSCAN));
  const last = $derived(Math.min(sheet.rowCount, Math.ceil((top + height) / ROW) + OVERSCAN));
  const rows = $derived(Array.from({ length: Math.max(0, last - first) }, (_, index) => first + index));
  const columns = $derived(Array.from({ length: sheet.columnCount }, (_, index) => index));
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex (The scroll region must support keyboard scrolling.) -->
<div class="scroll" tabindex="0" role="region" aria-label={label} bind:clientHeight={height} onscroll={(event) => (top = event.currentTarget.scrollTop)}>
  <table aria-rowcount={sheet.rowCount + 1}>
    <thead>
      <tr>
        <td class="corner"></td>
        {#each columns as column (column)}<th scope="col">{columnName(column)}</th>{/each}
      </tr>
    </thead>
    <tbody>
      {#if first > 0}<tr aria-hidden="true"><td class="gap" style:height={`${first * ROW}px`}></td></tr>{/if}
      {#each rows as row (row)}
        <tr class="row" aria-rowindex={row + 2}>
          <th scope="row">{row + 1}</th>
          {#each columns as column (column)}<td title={sheet.rows[row]?.[column]}>{sheet.rows[row]?.[column] ?? ''}</td>{/each}
        </tr>
      {/each}
      {#if last < sheet.rowCount}<tr aria-hidden="true"><td class="gap" style:height={`${(sheet.rowCount - last) * ROW}px`}></td></tr>{/if}
    </tbody>
  </table>
</div>

<style>
  .scroll { min-height: 0; overflow: auto; flex: 1; }
  table { border-collapse: separate; border-spacing: 0; font-size: var(--piui-text-sm); font-variant-numeric: tabular-nums; }
  th, td {
    box-sizing: border-box;
    height: 28px;
    min-width: 96px;
    max-width: 280px;
    padding: 0 var(--piui-space-2);
    border-right: 1px solid var(--piui-border-subtle);
    border-bottom: 1px solid var(--piui-border-subtle);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: start;
  }
  thead th, thead td { position: sticky; top: 0; z-index: 1; background: var(--piui-bg-raised); }
  tbody th { position: sticky; left: 0; min-width: 48px; background: var(--piui-bg-raised); color: var(--piui-text-muted); }
  .corner { left: 0; min-width: 48px; z-index: 2; }
  .gap { padding: 0; border: 0; }
</style>
