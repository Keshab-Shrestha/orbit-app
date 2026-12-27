import type { ServerProviderSkill } from "@orbit/contracts";
import { formatProviderSkillDisplayName } from "@orbit/shared/inlineSkills";
import { AtSign, FolderPlus, Paperclip, Plus, Puzzle, Search, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "../components/ui/menu";
import { useVoiceActions } from "../orbit/voice/voiceActions";
import { searchProviderSkills } from "../providerSkillSearch";

export interface ComposerAddActions {
  readonly onPlugins?: (() => void) | undefined;
  readonly allowFiles?: boolean;
  readonly onAddFolder?: (() => void) | undefined;
  readonly skills: readonly ServerProviderSkill[];
  readonly canMention: boolean;
  readonly insert: (text: string) => void;
}

export function AttachMenu({
  pick,
  onPlugins,
  allowFiles = true,
  onAddFolder,
  skills,
  canMention,
  insert,
}: ComposerAddActions & {
  pick: () => void;
}) {
  const [open, change] = useState(false);
  const available = useMemo(() => searchProviderSkills(skills, ""), [skills]);
  const hasMenu = !!onPlugins || !!onAddFolder || canMention || available.length > 0;
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={hasMenu ? "Add to chat" : "Attach files"}
      title={hasMenu ? "Add to chat" : "Attach files"}
      onClick={hasMenu ? undefined : pick}
    >
      <Plus aria-hidden />
    </Button>
  );
  useVoiceActions([
    ...(allowFiles
      ? [
          {
            phrases: ["attach a file", "attach files", "attach photo", "attach PDF"],
            run: () => {
              change(false);
              pick();
              return "Choose files to attach.";
            },
          },
        ]
      : []),
    ...(onPlugins
      ? [
          {
            phrases: ["browse plugins", "chat plugins"],
            run: () => {
              change(false);
              onPlugins();
              return "Browse chat plugins.";
            },
          },
        ]
      : []),
    ...(hasMenu
      ? [
          {
            phrases: open
              ? ["close attachments", "close add menu"]
              : ["open attachments", "show attachments", "open add menu"],
            run: () => {
              change(!open);
              return open ? "Add menu closed." : "Add menu opened.";
            },
          },
        ]
      : []),
    ...(open && onAddFolder
      ? [
          {
            phrases: ["add a project folder"],
            run: () => {
              change(false);
              onAddFolder();
              return "Choose a project folder.";
            },
          },
        ]
      : []),
    ...(open && canMention
      ? [
          {
            phrases: ["mention a file", "mention workspace file"],
            run: () => {
              change(false);
              insert("@");
              return "Search workspace files.";
            },
          },
        ]
      : []),
    ...(open && available.length
      ? [
          {
            phrases: ["browse skills", "choose a skill"],
            run: () => {
              change(false);
              insert("$");
              return "Search available skills.";
            },
          },
        ]
      : []),
  ]);
  if (!hasMenu) return button;
  return (
    <Menu open={open} onOpenChange={change}>
      <MenuTrigger render={button} />
      <MenuPopup
        side="top"
        align="start"
        sideOffset={8}
        aria-label="Add to chat"
        className="w-[min(23rem,calc(100vw-2rem))] [&_[data-slot=menu-item]]:min-h-8 pointer-coarse:[&_[data-slot=menu-item]]:min-h-11"
      >
        <MenuGroup>
          <MenuGroupLabel>Add</MenuGroupLabel>
          {allowFiles && (
            <MenuItem onClick={pick}>
              <Paperclip aria-hidden /> Attach files
              <span className="truncate text-xs text-muted-foreground">Photos, PDFs and more</span>
            </MenuItem>
          )}
          {onAddFolder && (
            <MenuItem onClick={onAddFolder}>
              <FolderPlus aria-hidden /> Add project folder
            </MenuItem>
          )}
          {canMention && (
            <MenuItem onClick={() => insert("@")}>
              <AtSign aria-hidden /> Mention workspace file
              <span className="ml-auto text-xs text-muted-foreground">@</span>
            </MenuItem>
          )}
        </MenuGroup>
        {onPlugins && (
          <MenuGroup>
            <MenuGroupLabel>Plugins</MenuGroupLabel>
            <MenuItem onClick={onPlugins}>
              <Puzzle aria-hidden /> Browse plugins
              <span className="ms-auto text-xs text-muted-foreground">Search and connect</span>
            </MenuItem>
          </MenuGroup>
        )}
        {!!available.length && (
          <MenuGroup>
            <MenuGroupLabel>Skills</MenuGroupLabel>
            {available.slice(0, 4).map((skill) => (
              <MenuItem key={skill.name} onClick={() => insert(`$${skill.name} `)}>
                <Sparkles aria-hidden />
                <span className="max-w-[52%] shrink-0 truncate">
                  {formatProviderSkillDisplayName(skill)}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {skill.shortDescription || skill.description}
                </span>
              </MenuItem>
            ))}
            <MenuItem onClick={() => insert("$")}>
              <Search aria-hidden /> Browse skills
              <span className="ml-auto text-xs text-muted-foreground">$</span>
            </MenuItem>
          </MenuGroup>
        )}
      </MenuPopup>
    </Menu>
  );
}
