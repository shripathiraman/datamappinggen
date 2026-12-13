/**
 * The login page's one illustrative moment: a real-looking mapping chain
 * (scenario 1: UI → API → DB) whose wires draw in once on load.
 */
const NODES = [
  { x: 24, kind: "UI", name: "Order screen", fields: ["Email", "Items › SKU", "Items › Qty"] },
  { x: 232, kind: "API", name: "POST /orders", fields: ["customer.email", "items[].sku", "items[].qty"] },
  { x: 440, kind: "DB", name: "sales.order_line", fields: ["cust_email", "sku", "quantity"] },
];
const W = 176;
const ROW_Y = (i: number) => 112 + i * 40;

export function MappingSketch() {
  return (
    <svg className="sketch" viewBox="0 0 640 260" role="img" aria-labelledby="sketch-title">
      <title id="sketch-title">
        Example mapping: the order screen's fields map to the POST /orders API, which maps to the sales.order_line table.
      </title>
      {NODES.slice(0, -1).map((n, ni) =>
        n.fields.map((_, fi) => {
          const x1 = n.x + W;
          const x2 = NODES[ni + 1]!.x;
          const y = ROW_Y(fi);
          return (
            <path
              key={`${ni}-${fi}`}
              className="sketch__wire"
              style={{ animationDelay: `${300 + ni * 450 + fi * 120}ms` }}
              d={`M${x1} ${y} C ${x1 + 16} ${y}, ${x2 - 16} ${y}, ${x2} ${y}`}
              pathLength={1}
            />
          );
        }),
      )}
      {NODES.map((n) => (
        <g key={n.name} transform={`translate(${n.x} 40)`}>
          <rect className="sketch__node" width={W} height={196} rx={10} />
          <text className="sketch__kind" x={16} y={28}>
            {n.kind}
          </text>
          <text className="sketch__name" x={16} y={50}>
            {n.name}
          </text>
          {n.fields.map((f, i) => (
            <g key={f} transform={`translate(0 ${ROW_Y(i) - 40})`}>
              <circle className="sketch__port" cx={n.x === 24 ? W : 0} cy={0} r={4} />
              {n.x !== 24 && n.x !== 440 && <circle className="sketch__port" cx={W} cy={0} r={4} />}
              <text className={n.kind === "UI" ? "sketch__label" : "sketch__path"} x={16} y={4}>
                {f}
              </text>
            </g>
          ))}
        </g>
      ))}
    </svg>
  );
}
