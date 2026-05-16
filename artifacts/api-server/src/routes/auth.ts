import { Router } from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import { db } from "../../../../lib/db/src/index.ts";
import { usersTable } from "../../../../lib/db/src/schema/users.ts";
import { eq } from "drizzle-orm";

const router = Router();
// 환경 변수에 JWT_SECRET이 설정 안 되어 있으면 안전을 위해 기본 비밀키를 씁니다.
const JWT_SECRET = process.env.JWT_SECRET || "team-auth-secret-key-7days";

// 📝 [1] 회원가입 API (/api/auth/register)
router.post("/register", async (req, res) => {
  const { email, password } = req.body;

  try {
    // 1. 이미 가입된 이메일 아이디인지 디비에서 먼저 조회
    const [existingUser] = await db.select().from(usersTable).where(eq(usersTable.email, email));
    if (existingUser) {
      return res.status(400).json({ message: "이미 가입된 이메일입니다." });
    }

    // 2. 사용자가 설정한 비밀번호를 눈으로 볼 수 없게 안전하게 암호화(해싱)
    const passwordHash = await bcrypt.hash(password, 10);

    // 3. 디비 유저 방에 새로운 회원 정보 저장
    const [newUser] = await db.insert(usersTable).values({
      email,
      passwordHash,
      // 기존 기둥들에 에러 안 나게 기본 빈 데이터들 매칭
      timelinePeriods: [],
      preferences: {},
    }).returning();

    return res.json({ message: "회원가입 성공", userId: newUser.id });
  } catch (err) {
    return res.status(500).json({ message: "서버 회원가입 오류 발생", error: err });
  }
});

// 🔑 [2] 로그인 API (/api/auth/login)
router.post("/login", async (req, res) => {
  const { email, password } = req.body;

  try {
    // 1. 입력한 이메일로 가입된 유저가 있는지 확인
    const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email));
    if (!user) {
      return res.status(400).json({ message: "이메일 또는 비밀번호가 일치하지 않습니다." });
    }

    // 2. 사용자가 입력한 비밀번호와 디비에 저장된 암호화된 비밀번호가 맞는지 대조
    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(400).json({ message: "이메일 또는 비밀번호가 일치하지 않습니다." });
    }

    // 3. ★ 핵심 요구사항: 일주일(7d) 동안 로그인 유지가 되는 JWT 토큰 발행
    const token = jwt.sign(
      { userId: user.id, email: user.email },
      JWT_SECRET,
      { expiresIn: "7d" } // 정확히 일주일 뒤 만료!
    );

    // 4. 프론트엔드가 사용할 수 있게 토큰과 필수 정보 넘겨주기
    return res.json({
      message: "로그인 성공",
      token,
      userId: user.id
    });
  } catch (err) {
    return res.status(500).json({ message: "서버 로그인 오류 발생", error: err });
  }
});

export default router;