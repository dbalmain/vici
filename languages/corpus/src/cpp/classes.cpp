// Access, a virtual base, and the special members a hierarchy actually declares.

class Canvas;

class Shape {
public:
    explicit Shape(int id) : id_(id) {}

    virtual ~Shape() = default;

    virtual void draw(Canvas& canvas) const = 0;

    int id() const { return id_; }

protected:
    void retarget(int id) { id_ = id; }

private:
    int id_;
};

class Circle final : public virtual Shape {
public:
    Circle(int id, double radius) : Shape(id), radius_(radius) {}

    void draw(Canvas& canvas) const override;

    double radius() const { return radius_; }

private:
    double radius_;
};

class Logger {
    friend class Shape;
    friend void audit(const Logger& logger);

public:
    Logger() = default;
    Logger(const Logger&) = delete;
    Logger& operator=(const Logger&) = delete;

    int take(int (*callback)(int value));
};

int Shape::id() const { return id_; }

void Circle::draw(Canvas& canvas) const {}
