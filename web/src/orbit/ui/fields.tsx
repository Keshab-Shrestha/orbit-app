// Orbit text fields. They are thin wrappers over the shared kit in components/ui.
import type { ComponentProps } from "react";

import { Input } from "../../components/ui/input";
import { NativeSelect } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";

export function TextInput(props: Omit<ComponentProps<typeof Input>, "size">) {
  return <Input size="compact" {...props} />;
}

export function TextArea(props: ComponentProps<typeof Textarea>) {
  return <Textarea size="sm" {...props} />;
}

export function SelectBox(props: Omit<ComponentProps<typeof NativeSelect>, "size">) {
  return <NativeSelect size="compact" {...props} />;
}
