import { CommonModule } from '@angular/common';
import { Component, computed, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PauseShellComponent } from '../../shared/pause-shell/pause-shell.component';
import {
  CharacterWeaponEdit,
  EditableSaveFields,
  EditableSaveSession,
  SaveEditorService,
} from '../../services/save-editor.service';

type EditSectionTab = 'general' | 'jason' | 'lucia';

interface NumericFieldMeta {
  key: 'checking' | 'savings' | 'jasonPocket' | 'luciaPocket' | 'wanted' | 'deaths' | 'shots' | 'fish';
  label: string;
  group: 'Finances' | 'Player Activity';
}

const NUMERIC_FIELDS: NumericFieldMeta[] = [
  { key: 'checking', label: 'Checking (BuckMe)', group: 'Finances' },
  { key: 'savings', label: 'Family Savings', group: 'Finances' },
  { key: 'jasonPocket', label: "Jason's Pocket", group: 'Finances' },
  { key: 'luciaPocket', label: "Lucia's Pocket", group: 'Finances' },
  { key: 'wanted', label: 'Times Wanted', group: 'Player Activity' },
  { key: 'deaths', label: 'Deaths', group: 'Player Activity' },
  { key: 'shots', label: 'Shots Fired', group: 'Player Activity' },
  { key: 'fish', label: 'Fish Caught', group: 'Player Activity' },
];

@Component({
  selector: 'app-save-edit',
  standalone: true,
  imports: [CommonModule, FormsModule, PauseShellComponent],
  templateUrl: './save-edit.component.html',
})
export class SaveEditComponent {
  private readonly editor = inject(SaveEditorService);

  readonly exit = output<void>();

  readonly session = signal<EditableSaveSession | null>(null);
  readonly fields = signal<EditableSaveFields | null>(null);
  readonly activeTab = signal<EditSectionTab>('general');
  readonly statusMessage = signal<string | null>(null);
  readonly errorMessage = signal<string | null>(null);
  readonly busy = signal<boolean>(false);

  readonly numericFieldDefs = NUMERIC_FIELDS;

  readonly activeCharEdit = computed<CharacterWeaponEdit | null>(() => {
    const f = this.fields();
    if (!f) return null;
    if (this.activeTab() === 'jason') return f.jason;
    if (this.activeTab() === 'lucia') return f.lucia;
    return null;
  });

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    this.busy.set(true);
    this.errorMessage.set(null);
    this.statusMessage.set(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sess = await this.editor.loadSession(bytes, file.name);
      this.session.set(sess);
      this.fields.set(structuredClone(sess.fields));
      this.statusMessage.set(`Loaded "${sess.title}" (${sess.isAsav ? 'ASAV' : 'JSAV'}).`);
    } catch (err: any) {
      this.errorMessage.set(err?.message || 'Failed to decode save file.');
    } finally {
      this.busy.set(false);
    }
  }

  resetToOriginal(): void {
    const sess = this.session();
    if (!sess) return;
    this.fields.set(structuredClone(sess.fields));
    this.statusMessage.set('Reset all fields to original save values.');
    this.errorMessage.set(null);
  }

  getNumericValue(key: NumericFieldMeta['key']): number | null {
    return this.fields()?.[key] ?? null;
  }

  setNumericValue(key: NumericFieldMeta['key'], value: number | string | null): void {
    const f = this.fields();
    if (!f) return;
    const num = value === null || value === '' ? null : Number(value);
    f[key] = num !== null && Number.isFinite(num) ? Math.max(0, Math.round(num)) : null;
  }

  async downloadAsav(): Promise<void> {
    const sess = this.session();
    const f = this.fields();
    if (!sess || !f) return;
    this.busy.set(true);
    this.errorMessage.set(null);
    try {
      const bytes = await this.editor.exportAsav(sess, f);
      this.triggerDownload(bytes, sess.fileName || '0', 'application/octet-stream');
      this.statusMessage.set(`Exported re-signed ASAV (${(bytes.length / 1024).toFixed(1)} KB).`);
    } catch (err: any) {
      this.errorMessage.set(err?.message || 'Failed to export ASAV.');
    } finally {
      this.busy.set(false);
    }
  }

  downloadJsav(): void {
    const sess = this.session();
    const f = this.fields();
    if (!sess || !f) return;
    const bytes = this.editor.exportJsav(sess, f);
    this.triggerDownload(bytes, `${sess.fileName || '0'}.jsav`, 'application/octet-stream');
    this.statusMessage.set(`Exported JSAV (${(bytes.length / 1024).toFixed(1)} KB).`);
  }

  downloadJson(): void {
    const sess = this.session();
    const f = this.fields();
    if (!sess || !f) return;
    const doc = this.editor.buildEditedDoc(sess, f);
    const json = JSON.stringify(doc, null, 2);
    const bytes = new TextEncoder().encode(json);
    this.triggerDownload(bytes, `${sess.fileName || '0'}.json`, 'application/json');
    this.statusMessage.set('Exported decoded JSON.');
  }

  private triggerDownload(bytes: Uint8Array, fileName: string, mime: string): void {
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
