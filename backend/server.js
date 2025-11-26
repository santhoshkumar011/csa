import axios from "axios";
import bodyParser from "body-parser";
import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import jwt from "jsonwebtoken";
import pkg from "pg";

dotenv.config();
const { Pool } = pkg;
const app = express();

const PORT = process.env.PORT || 5001;
const SECRET_KEY = process.env.JWT_SECRET || "mysecretkey123";

// ✅ Middleware setup
app.use(
  cors({
    origin: "*",
    credentials: true,
  })
);

app.use(bodyParser.json());

// 🗄️ PostgreSQL Connection
const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    "postgresql://postgres:1234@localhost:5432/csa",
  ssl:
    process.env.NODE_ENV === "production"
      ? { rejectUnauthorized: false }
      : false,
});

// ---------------------- 🔒 JWT Middleware ----------------------
function verifyToken(req, res, next) {
  const authHeader = req.headers["authorization"];

  if (!authHeader)
    return res.status(401).json({ message: "No token provided" });

  const token = authHeader.split(" ")[1];
  jwt.verify(token, SECRET_KEY, (err, decoded) => {
    if (err) return res.status(403).json({ message: "Invalid token" });
    console.log("🧩 Decoded Token:", decoded);
    req.user = decoded;
    next();
  });
}

// ---------------------- 🧩 AUTH ----------------------
app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password, role } = req.body;
    const result = await pool.query(
      "SELECT * FROM users WHERE email = $1 AND role = $2",
      [email, role]
    );
    const user = result.rows[0];

    if (!user || user.password !== password)
      return res.status(401).json({ message: "Invalid credentials" });

    const token = jwt.sign(
      { email: user.email, role: user.role, name: user.name, id: user.id },
      SECRET_KEY,
      { expiresIn: "1h" }
    );

    res.json({ token, role: user.role, name: user.name, id: user.id });
  } catch (err) {
    console.error("Login Error:", err);
    res.status(500).json({ message: "Server error during login" });
  }
});

// 🆕 Signup endpoint
app.post("/api/auth/signup", async (req, res) => {
  try {
    const { name, email, password, role } = req.body;

    // Validate required fields
    if (!name || !email || !password || !role) {
      return res.status(400).json({ message: "Name, email, password, and role are required" });
    }

    // Validate role
    if (role !== "student" && role !== "counselor") {
      return res.status(400).json({ message: "Role must be either 'student' or 'counselor'" });
    }

    // Check if user already exists
    const existingUser = await pool.query(
      "SELECT * FROM users WHERE email = $1",
      [email]
    );

    if (existingUser.rows.length > 0) {
      return res.status(400).json({ message: "User with this email already exists" });
    }

    // Insert new user
    const result = await pool.query(
      "INSERT INTO users (name, email, password, role) VALUES ($1, $2, $3, $4) RETURNING id, name, email, role",
      [name, email, password, role]
    );

    const newUser = result.rows[0];

    // Generate token
    const token = jwt.sign(
      { email: newUser.email, role: newUser.role, name: newUser.name, id: newUser.id },
      SECRET_KEY,
      { expiresIn: "1h" }
    );

    res.status(201).json({
      message: "User created successfully",
      token,
      role: newUser.role,
      name: newUser.name,
      id: newUser.id,
    });
  } catch (err) {
    console.error("Signup Error:", err);
    res.status(500).json({ message: "Server error during signup" });
  }
});

// ---------------------- 👨‍🏫 COUNSELORS ----------------------
app.get("/api/counselors", verifyToken, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id, name, email, role FROM users WHERE role = 'counselor'"
    );
    res.json(result.rows);
  } catch (err) {
    console.error("Counselor Fetch Error:", err);
    res.status(500).json({ message: "Failed to fetch counselors" });
  }
});

// ---------------------- 🧑‍🎓 STUDENT APPOINTMENTS ----------------------
app.get("/api/appointments/student/:id", verifyToken, async (req, res) => {
  try {
    let { id } = req.params;
    if (id.startsWith("student_")) id = id.split("_")[1]; // handle frontend pattern

    const result = await pool.query(
      `SELECT a.*, u.name AS counselor_name 
       FROM appointments a 
       JOIN users u ON a.counselor_id = u.id 
       WHERE a.student_id = $1 
       ORDER BY a.date DESC`,
      [parseInt(id)]
    );
    res.json(result.rows);
  } catch (err) {
    console.error("Student Appointments Error:", err);
    res.status(500).json({ message: "Failed to fetch student appointments" });
  }
});

// ---------------------- 🗓️ APPOINTMENTS (Main Route) ----------------------
app.get("/api/appointments", verifyToken, async (req, res) => {
  try {
    const { role, id } = req.user;

    console.log("🎯 Fetching appointments for user:", req.user);

    let query = "";
    if (role === "student") {
      query = `
        SELECT a.*, u.name AS counselor_name 
        FROM appointments a
        JOIN users u ON a.counselor_id = u.id
        WHERE student_id = $1
        ORDER BY a.date DESC`;
    } else if (role === "counselor") {
      query = `
        SELECT a.*, u.name AS student_name 
        FROM appointments a
        JOIN users u ON a.student_id = u.id
        WHERE counselor_id = $1
        ORDER BY a.date DESC`;
    }

    const result = await pool.query(query, [id]);
    console.log("📦 Query Result:", result.rows);

    res.json({ appointments: result.rows });
  } catch (err) {
    console.error("Appointments Error:", err);
    res.status(500).json({ message: "Failed to fetch appointments" });
  }
});

// 📄 Get appointment by id (with joined names)
app.get("/api/appointments/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      `SELECT a.*, s.name AS student_name, c.name AS counselor_name
       FROM appointments a
       JOIN users s ON a.student_id = s.id
       JOIN users c ON a.counselor_id = c.id
       WHERE a.id = $1`,
      [id]
    );
    if (result.rows.length === 0)
      return res.status(404).json({ message: "Appointment not found" });
    res.json(result.rows[0]);
  } catch (err) {
    console.error("Appointment Fetch Error:", err);
    res.status(500).json({ message: "Failed to fetch appointment" });
  }
});

// 🆕 Create appointment
app.post("/api/appointments", verifyToken, async (req, res) => {
  try {
    const studentId = req.user.id;
    const { counselor_id, date, time, title = null } = req.body;

    if (!counselor_id || !date || !time) {
      return res
        .status(400)
        .json({ message: "counselor_id, date and time are required" });
    }

    const insert = await pool.query(
      `INSERT INTO appointments (student_id, counselor_id, title, date, time, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')
       RETURNING *`,
      [studentId, counselor_id, title, date, time]
    );

    res
      .status(201)
      .json({ message: "Appointment created", appointment: insert.rows[0] });
  } catch (err) {
    console.error("Create Appointment Error:", err);
    res.status(500).json({ message: "Failed to create appointment" });
  }
});

// ✏️ Update appointment (status or basic fields)
app.put("/api/appointments/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, title, date, time } = req.body;

    const fields = [];
    const values = [];
    let idx = 1;
    if (status) {
      fields.push(`status = $${idx++}`);
      values.push(status);
    }
    if (title) {
      fields.push(`title = $${idx++}`);
      values.push(title);
    }
    if (date) {
      fields.push(`date = $${idx++}`);
      values.push(date);
    }
    if (time) {
      fields.push(`time = $${idx++}`);
      values.push(time);
    }

    if (fields.length === 0)
      return res.status(400).json({ message: "No fields to update" });

    values.push(id);
    const result = await pool.query(
      `UPDATE appointments SET ${fields.join(", ")} WHERE id = $${idx} RETURNING *`,
      values
    );
    if (result.rows.length === 0)
      return res.status(404).json({ message: "Appointment not found" });
    res.json({ message: "Appointment updated", appointment: result.rows[0] });
  } catch (err) {
    console.error("Update Appointment Error:", err);
    res.status(500).json({ message: "Failed to update appointment" });
  }
});

// 🗑️ Delete appointment
app.delete("/api/appointments/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      `DELETE FROM appointments WHERE id = $1 RETURNING id`,
      [id]
    );
    if (result.rows.length === 0)
      return res.status(404).json({ message: "Appointment not found" });
    res.json({ message: "Appointment deleted", id: result.rows[0].id });
  } catch (err) {
    console.error("Delete Appointment Error:", err);
    res.status(500).json({ message: "Failed to delete appointment" });
  }
});

// ---------------------- 🕓 SLOTS ----------------------

// 🧠 Get all slots (for counselors only)
app.get("/api/slots", verifyToken, async (req, res) => {
  try {
    const { role, id } = req.user;
    const result =
      role === "counselor"
        ? await pool.query(
          "SELECT id, counselor_id, date, time, duration FROM slots WHERE counselor_id = $1 ORDER BY date ASC",
          [id]
        )
        : await pool.query(
          "SELECT id, counselor_id, date, time, duration FROM slots ORDER BY date ASC"
        );

    res.json(result.rows);
  } catch (err) {
    console.error("🔥 Get Slots Error:", err.message);
    res.status(500).json({ message: "Failed to fetch slots", error: err.message });
  }
});

// 🆕 Add new slot
app.post("/api/slots", verifyToken, async (req, res) => {
  try {
    console.log("🎯 Incoming slot creation request...");
    console.log("Decoded User:", req.user);

    const { role, id } = req.user;
    if (role.toLowerCase() !== "counselor") {
      return res.status(403).json({ message: "Only counselors can add slots" });
    }

    const { date, time, duration } = req.body;

    if (!date || !time) {
      return res.status(400).json({ message: "Date and time are required" });
    }

    const result = await pool.query(
      "INSERT INTO slots (counselor_id, date, time, duration) VALUES ($1, $2, $3, $4) RETURNING *",
      [id, date, time, duration || 30]
    );

    console.log("✅ Slot inserted:", result.rows[0]);
    res.status(201).json({ message: "Slot added successfully", slot: result.rows[0] });
  } catch (err) {
    console.error("🔥 Add Slot Error:", err.message);
    res.status(500).json({ message: "Failed to add slot", error: err.message });
  }
});

// 🎯 Get slots for a specific counselor (for students booking)
app.get("/api/slots/counselor/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      "SELECT id, counselor_id, date, time, duration FROM slots WHERE counselor_id = $1 ORDER BY date ASC",
      [id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error("🔥 Get Counselor Slots Error:", err.message);
    res.status(500).json({ message: "Failed to fetch counselor slots", error: err.message });
  }
});

// ---------------------- 💬 AI Chatbot ----------------------
app.post("/api/chatbot", async (req, res) => {
  const { message } = req.body;
  if (!message)
    return res.status(400).json({ response: "Message is required" });

  try {
    const response = await axios.post(
      "https://router.huggingface.co/v1/chat/completions",
      {
        model: "zai-org/GLM-4.6:novita",
        messages: [
          {
            role: "system",
            content:
              "You are a helpful assistant for a counselor scheduler app.",
          },
          { role: "user", content: message },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.HF_API_KEY}`,
          "Content-Type": "application/json",
        },
      }
    );

    const botReply =
      response.data?.choices?.[0]?.message?.content ||
      "Sorry, I didn’t catch that. Could you repeat?";
    res.json({ response: botReply });
  } catch (error) {
    console.error("AI Chat Error:", error.message);
    res
      .status(500)
      .json({ response: "AI chatbot temporarily unavailable." });
  }
});

// ---------------------- 🚀 SERVER ----------------------
app.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Server running on http://0.0.0.0:${PORT}`);
});

