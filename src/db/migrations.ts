// 백업 파일 마이그레이션. Dexie를 import하지 않는다.
//
// 저장 구조를 바꿀 때 해야 할 일 (CLAUDE.md '데이터 보존'):
//   1. SCHEMA_VERSION을 1 올린다.
//   2. database.ts에 this.version(새 번호).stores(...).upgrade(...)를 추가해
//      브라우저에 이미 있는 데이터를 바꾼다.
//   3. 아래 EXPORT_MIGRATIONS에 { from: 이전 번호, migrate } 를 추가해
//      예전 백업 파일도 불러올 수 있게 한다. migrate는 순수 함수여야 하고 테스트를 붙인다.

export const APP_ID = 'creative-workbench';
export const SCHEMA_VERSION = 9;

/** schemaVersion이 from인 백업 파일 내용을 from+1 구조로 바꾼다. */
export type ExportMigration = {
  from: number;
  migrate: (envelope: RawEnvelope) => RawEnvelope;
};

export type RawEnvelope = {
  app: string;
  schemaVersion: number;
  exportedAt: string;
  scope: string;
  workId?: string;
  workTitle?: string;
  data: Record<string, unknown[]>;
};

export const EXPORT_MIGRATIONS: ExportMigration[] = [
  // v1 → v2: 독자 지표 스냅샷·가설 테이블이 새로 생겼다. v1 파일에는 없으니 빈 목록으로 본다.
  { from: 1, migrate: (env) => ({ ...env, schemaVersion: 2 }) },
  // v2 → v3: 고증 DB·SF 용어집·처리 기록 테이블이 새로 생겼다. v2 파일에는 없으니 그대로 둔다
  // (파일에 없는 테이블은 '교체'해도 이 기기 것을 지우지 않는다).
  { from: 2, migrate: (env) => ({ ...env, schemaVersion: 3 }) },
  // v3 → v4: 인물 네트워크 수동 보정 테이블이 새로 생겼다. v3 파일에는 없으니 그대로 둔다.
  { from: 3, migrate: (env) => ({ ...env, schemaVersion: 4 }) },
  // v4 → v5: 신화 DB(존재·존재 관계) 테이블이 새로 생겼다. v4 파일에는 없으니 그대로 둔다.
  { from: 4, migrate: (env) => ({ ...env, schemaVersion: 5 }) },
  // v5 → v6: 보스 테이블이 새로 생겼다. v5 파일에는 없으니 그대로 둔다.
  { from: 5, migrate: (env) => ({ ...env, schemaVersion: 6 }) },
  // v6 → v7: 보스 패턴에 경고 처리(warningMarks, 선택 항목)가 생겼다. v6 파일의 패턴은 처리한 경고가 없는 것으로 본다.
  { from: 6, migrate: (env) => ({ ...env, schemaVersion: 7 }) },
  // v7 → v8: 보스 패턴에 더한 상자·빈 칸(extras·cuts)과 탄 하나하나(bullets, 모두 선택 항목)가 생겼다. v7 파일엔 없는 것으로 본다.
  { from: 7, migrate: (env) => ({ ...env, schemaVersion: 8 }) },
  // v8 → v9: 보스에 플레이어 조작 범위(control, 선택 항목)가 생겼다. v8 파일엔 없으니 아레나 전체·모든 조작으로 본다.
  { from: 8, migrate: (env) => ({ ...env, schemaVersion: 9 }) },
];
