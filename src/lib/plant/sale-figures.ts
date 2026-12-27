/**
 * SQL for the cost of a sale. Join it after `sales_transactions st`:
 * f.charcoal_cost  its charcoal, with every correction that came later
 * f.selling        what was spent to sell it: transport, loading, commission, empty bags
 */
export const SALE_FIGURES = `cross join lateral (select
    (coalesce((select sum(l.cogs_amount) from sale_lines_consumed l where l.sale_id = st.id), 0)
      + coalesce((select sum(t.amount_piastres) / 100.0 from late_costs t
                   where t.sale_id = st.id and not t.returned), 0))::numeric(18,2) as charcoal_cost,
    (coalesce((select sum(k.amount) from sale_costs k where k.sale_id = st.id), 0)
      - coalesce((select sum(m.value_piastres) / 100.0 from packing_moves m
                   where m.source_type = 'Sale' and m.source_id = st.id), 0))::numeric(18,2) as selling) f`;
