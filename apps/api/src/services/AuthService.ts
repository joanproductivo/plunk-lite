import bcrypt from 'bcrypt';

import {prisma} from '../database/prisma.js';

import {UserService} from './UserService.js';

export class AuthService {
  public static async generateHash(password: string): Promise<string> {
    return new Promise((resolve, reject) => {
      void bcrypt.hash(password, 10, (err, res) => {
        if (err) {
          return reject(err);
        }
        resolve(res);
      });
    });
  }

  public static async verifyHash(password: string, hash: string) {
    return new Promise((resolve, reject) => {
      void bcrypt.compare(password, hash, (err, res) => {
        if (err) {
          return reject(err);
        }
        return resolve(res);
      });
    });
  }

  public static async verifyCredentials(email: string, password: string) {
    const user = await UserService.email(email);

    if (!user) {
      return false;
    }

    // Plunk Lite: the hash comes from the database. The account is cached for a minute under the address
    // as typed, so the one in it may be that of an old password.
    const stored = await prisma.user.findUnique({where: {id: user.id}, select: {password: true}});

    if (!stored?.password) {
      return false;
    }

    return await this.verifyHash(password, stored.password);
  }
}
