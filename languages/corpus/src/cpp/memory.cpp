// Owning pointers, references, and the cast spellings the grammar leaves as calls.

class Widget {
public:
    explicit Widget(int n) : n_(n) {}
    int n() const { return this->n_; }

private:
    int n_;
};

std::unique_ptr<Widget> own = std::make_unique<Widget>(1);
std::shared_ptr<Widget> shared = std::shared_ptr<Widget>(own.get());

void take(Widget&& value);

Widget&& alias = std::move(*own);

Widget* fresh = new Widget(2);
delete fresh;

int* block = new int[4];
delete[] block;

Shape* as_shape(Circle* circle) {
    return dynamic_cast<Shape*>(circle);
}

int truncated(double value) {
    return static_cast<int>(value);
}
