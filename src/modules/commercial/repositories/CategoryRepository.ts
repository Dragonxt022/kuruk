import { BaseRepository, type Row } from '../../../core/database/repository';

export class CategoryRepository extends BaseRepository {
  constructor() {
    super('categories');
  }

  listAll(): Row[] {
    return this.raw('SELECT id, name, parent_id, image_url FROM categories WHERE deleted_at IS NULL ORDER BY name');
  }

  // updated_at junto: sem ele a troca de categoria não ia para as outras máquinas no sync.
  migrateProducts(fromId: number, toId: number | null): void {
    if (toId != null) {
      this.rawRun("UPDATE products SET category_id = ?, updated_at = datetime('now') WHERE category_id = ?", toId, fromId);
    } else {
      this.rawRun("UPDATE products SET category_id = NULL, updated_at = datetime('now') WHERE category_id = ?", fromId);
    }
  }
}

export const categoryRepository = new CategoryRepository();
