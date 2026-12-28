import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, rectSortingStrategy, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ReactNode } from "react";
import { useMediaQuery } from "~/hooks/useMediaQuery";

export function SortablePins({ ids, move, children, grid = false }: {
  grid?: boolean;
  ids: string[];
  move: (from: string, to: string) => void;
  children: ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={grid ? [] : [restrictToVerticalAxis]}
      onDragEnd={({ active, over }) => {
        if (over && active.id !== over.id) move(String(active.id), String(over.id));
      }}
    >
      <SortableContext items={ids} strategy={grid ? rectSortingStrategy : verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}

export function SortablePin({ id, children }: { id: string; children: ReactNode }) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const { setNodeRef, transform, transition, listeners, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      className="orbit-sortable-pin"
      data-moving={isDragging || undefined}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: reduced ? "none" : transition,
      }}
      onDragStart={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
}
