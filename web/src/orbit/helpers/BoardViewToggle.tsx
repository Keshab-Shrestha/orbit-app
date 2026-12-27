import { macDesktop } from "../../lib/macDefaults";
import { Tabs } from "../../components/ui/tabs";
import { BOARD_VIEWS, type BoardView } from "./boardViews";

const views = macDesktop
  ? BOARD_VIEWS.map((item) => (item.id === "agents" ? { ...item, label: "By assignee" } : item))
  : BOARD_VIEWS;

/** Goal cards live in their state lanes. Arrow keys switch between Board views. */
export const BoardViewToggle = ({
  view,
  onChange,
}: {
  readonly view: BoardView;
  readonly onChange: (view: BoardView) => void;
}) => <Tabs label="Board view" items={views} value={view} onChange={onChange} />;
