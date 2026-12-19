using System;

var point = (X: 1, Y: 2);
var (x, y) = point;
(int A, int B) labeled = (x, y);
Console.WriteLine(labeled.A + labeled.B);
