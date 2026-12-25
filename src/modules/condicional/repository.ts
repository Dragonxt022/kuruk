import { BaseRepository } from '../../core/database/repository';

export class CondicionalRepository extends BaseRepository {
  constructor() {
    super('condicionais');
  }
}

export const condicionalRepository = new CondicionalRepository();
